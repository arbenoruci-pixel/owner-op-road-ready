'use client';
import React,{useEffect,useRef,useState} from 'react';
import {freightReadTarget} from './compactReadingV1104101.js';
import CompactReading from './CompactReadingV1104101.jsx';
import {readDocumentAutomatically} from './readerAiFallbackV110398.js';
import {originalDigest} from '../../../../lib/reader-ai/read.js';
import {partialShippingPage} from '../../../../packages/smart-reader-core/src/shortFormDelivery.js';
import {deliveryChoice,confirmDeliveryChoice} from '../../../../lib/reader-ai/deliveryReview.js';
import {bolChoices,confirmBolChoice} from '../../../../lib/reader-ai/bolChoices.js';
import {applyAutomaticReading} from '../../../../lib/reader-ai/automatic.js';
import {SMART_READING_VERSION} from '../../../../lib/reader-ai/smartReading.js';
import {withAiAbort} from '../../../../lib/reader-ai/diagnostics.js';
import styles from './CompactReadingV1104101.module.css';

function useOriginal(file){
  const [url,setUrl]=useState('');
  useEffect(()=>{
    if(!file){setUrl('');return;}
    const objectUrl=URL.createObjectURL(file);
    setUrl(objectUrl);
    return ()=>URL.revokeObjectURL(objectUrl);
  },[file]);
  return url;
}

function DeliveryCheck({url,disabled,onChoose,allowBol,onNumber}){
  const [deliveryDate,setDate]=useState('');
  return <div>
    <div className={styles.value} style={{flexWrap:'wrap'}}>
      {url?<details><summary>View original</summary><div className={styles.original}><img src={url} alt="Original page for checking the delivery signature"/></div></details>:null}
      {onNumber?<button type="button" disabled={disabled} onClick={onNumber}>Edit BOL #</button>:null}
    </div>
    <div className={styles.fields} style={{gridTemplateColumns:'1fr'}}><label>Delivery date, if clear<input type="date" value={deliveryDate} onChange={event=>setDate(event.target.value)} disabled={disabled}/></label></div>
    <button type="button" className={styles.primary} disabled={disabled||!url} onClick={()=>onChoose('pod',deliveryDate)}>Confirm signed POD</button>
    {allowBol?<button type="button" disabled={disabled||!url} onClick={()=>onChoose('bol','')}>BOL only</button>:null}
  </div>;
}

export default function SmartReading(props){
  const {analysis,result,group,sources,onConfirm,onField,disabled}=props;
  const [mode,setMode]=useState('reading'),[message,setMessage]=useState('Reading and checking the original…'),[retry,setRetry]=useState(0);
  const latest=useRef(props),active=useRef(0),controller=useRef(null);latest.current=props;
  const page=result.pages.find(p=>group.pageIds.includes(p.id)),sourceImageId=`${result.documentId}:${page?.id}:original`,file=sources[sourceImageId];
  useEffect(()=>{
    const generation=++active.current,request=new AbortController();controller.current=request;
    const timer=setTimeout(()=>request.abort(),120000),revision=result.reviewRevision;
    const abort=()=>request.abort();props.signal?.addEventListener('abort',abort,{once:true});
    const finish=(state,text)=>{if(active.current===generation){setMode(state);setMessage(text);}};
    (async()=>{
      if(result.automaticReading){finish('done',result.automaticReading.message);return;}
      if(!file||result.documents.length!==1||result.pages.length!==1||result.pageCount!==1||group.pageIds.length!==1||group.boundaryReview){finish('legacy','Check these pages together.');return;}
      if(analysis.userSelectedTypeV11036){finish('legacy','');return;}
      const prepared=retry===0&&analysis.automaticReadingStage?analysis:await readDocumentAutomatically(analysis,file,{signal:request.signal});
      if(request.signal.aborted||active.current!==generation)return;
      const stage=prepared?.automaticReadingStage;
      if(!stage||stage.state==='local'){finish(stage?.state==='local'?'local':'legacy','');return;}
      const {state,reason,httpStatus,limitScope,outputIssue,model,version}=stage;
      const diagnostic={state,reason,httpStatus,limitScope,outputIssue,model,version};
      if(stage.state!=='completed'){
        latest.current.onConfirm({...latest.current.result,automaticReadingDiagnostic:diagnostic});
        finish('attention',outputIssue==='invalid_schema'&&['bol','pod'].includes(group.kind)
          ?'The AI check failed. Review the details read from this page.':stage.message);return;
      }
      const originalHash=await originalDigest(file.arrayBuffer());
      if(stage.version!==SMART_READING_VERSION||stage.pageNumber!==page.number||stage.originalHash!==originalHash)throw new Error('The original could not be verified. Read it again.');
      const {cloudSession}=await import('../../../../lib/owner-op-cloud/client.js');
      const session=await withAiAbort(()=>cloudSession(),request.signal);
      if(session?.user?.id!==stage.accountId){finish('attention','Account changed. Read the document again.');return;}
      if(request.signal.aborted||active.current!==generation)return;
      const current=latest.current;
      if(current.disabled||current.result.documentId!==result.documentId||current.result.reviewRevision!==revision){finish('attention','Your changes are kept.');return;}
      const next=applyAutomaticReading(current.result,stage.result,{groupId:group.id,pageId:page.id,sourceImageId,imageHash:stage.imageHash,originalHash,expectedRevision:revision});
      next.automaticReadingDiagnostic=diagnostic;
      current.onConfirm(next);finish('done',next.automaticReading.message);
    })().catch(e=>finish('attention',e.name==='AbortError'?'Reading stopped. The original is kept.':e.message))
      .finally(()=>clearTimeout(timer));
    return()=>{active.current++;request.abort();clearTimeout(timer);props.signal?.removeEventListener('abort',abort);};
  },[analysis,result.documentId,page?.id,retry]);
  const chooseDelivery=mode!=='reading'&&file&&deliveryChoice(result,group);
  const checkedDelivery=group.typeCorrection?.origin==='human'&&group.typeCorrection.delivery;
  const choices=mode!=='reading'&&file?bolChoices(result,group):[];
  const url=useOriginal(chooseDelivery||choices.length?file:null);
  const shortDate=group.fields.documentDate?.issues?.includes('short_date_requires_review')&&
    group.fields.documentDate.status==='needs_review'&&group.fields.documentDate.candidates[0]?.rawValue;
  const shipping=['bol','pod'].includes(group.kind);
  const focus=shipping&&file&&result.pageCount===1&&result.documents.length===1&&!group.boundaryReview;
  if((mode==='local'&&!focus||mode==='legacy'&&(!focus||analysis.userSelectedTypeV11036))&&!chooseDelivery&&!checkedDelivery&&!choices.length)return <CompactReading {...props} autoRead={mode==='legacy'&&(result.pageCount===1
    ?!analysis.automaticReadingStage&&!analysis.userSelectedTypeV11036
    :freightReadTarget(analysis,result,sources)===group.id)}/>;
  const partial=shipping&&result.pageCount===1&&partialShippingPage(page);
  const visible=Object.entries(group.fields).filter(([key,f])=>f.value&&
    (!focus||['poNumber','trailerNumber','sealNumber','deliveryDate','documentDate'].includes(key))&&
    (group.kind!=='rate_confirmation'||['loadNumber','broker','totalRate','pickupDate','deliveryDate'].includes(key))&&(f.status==='confirmed'||
    (shipping||mode==='attention')&&mode!=='reading'&&f.status==='supported'&&(!result.automaticReading?.ready||f.calculation)));
  function chooseNumber(value){
    try{
      const next=confirmBolChoice(latest.current.result,{documentId:result.documentId,groupId:group.id,pageId:page.id,
        sourceImageId,expectedRevision:result.reviewRevision,userConfirmed:true,value});
      onConfirm(next);setMode('done');setMessage('BOL number confirmed.');
    }catch(error){setMode('attention');setMessage(error.message);}
  }
  function choose(kind,deliveryDate){
    try{
      const next=confirmDeliveryChoice(latest.current.result,{documentId:result.documentId,groupId:group.id,pageId:page.id,
        sourceImageId,expectedRevision:result.reviewRevision,userConfirmed:true,kind,deliveryDate});
      onConfirm(next);setMode('done');setMessage(kind==='pod'?'Signed POD confirmed.':'Bill of lading confirmed.');
    }catch(error){setMode('attention');setMessage(error.message);}
  }
  return <section className={styles.card} aria-label={`Automatic reading for ${group.label}`}>
    {!chooseDelivery?<h3>{mode==='reading'?'Reading and checking…':focus?(group.kind==='pod'?'Proof of delivery':'Pickup BOL'):result.automaticReading?.ready?'Details ready':group.label}</h3>:null}
    {partial?<p role="status">Page {partial.current} of {partial.total}. Only this page was scanned. Check the other pages for additional items or exceptions.</p>:null}
    {message&&(!chooseDelivery||mode==='attention')?<p role="status">{message}</p>:null}
    {focus&&mode!=='reading'&&!choices.length&&(!chooseDelivery||!group.fields.bolNumber?.value)?<div className={styles.value}>
      <span><b>BOL #</b> <strong style={{fontSize:20,overflowWrap:'anywhere'}}>{group.fields.bolNumber?.value||'Check original'}</strong></span>
      <button type="button" disabled={disabled} onClick={()=>onField('bolNumber')}>{group.fields.bolNumber?.value?'Edit':'Enter BOL number'}</button>
    </div>:null}
    {choices.length?<div>
      <b>Check the BOL number on the original</b>
      {new Set(choices.map(c=>c.value.replace(/O/g,'0'))).size===1?<p>Check 0 (zero) and O (letter).</p>:null}
      {!chooseDelivery&&url?<div className={styles.original}><img src={url} alt="Original page for checking the BOL number"/></div>:null}
      {choices.map(c=><div className={styles.value} key={c.value}>
        <button type="button" disabled={disabled||!url} onClick={()=>chooseNumber(c.value)}>Use {c.value}</button>
        <span>{c.images.size===1?'Read once':'Read '+c.images.size+' times'}</span>
      </div>)}
      <button type="button" disabled={disabled} onClick={()=>onField('bolNumber')}>Enter another number</button>
    </div>:null}
    {chooseDelivery?<DeliveryCheck url={url} disabled={disabled} onChoose={choose}
      onNumber={group.fields.bolNumber?.value?()=>onField('bolNumber'):null}
      allowBol={!['deliveryDate','deliveredTo','loadNumber'].some(key=>group.fields[key]?.status==='confirmed')}/>:null}
    {checkedDelivery==='receiver_signed'&&!group.fields.deliveryDate?.value?<button type="button" disabled={disabled} onClick={()=>onField('deliveryDate')}>Enter delivery date</button>:null}
    {(!focus||!chooseDelivery&&mode!=='reading'&&visible.length>0)?<div className={styles.values}>{visible.map(([key,f])=><div className={styles.value} key={key}><span><b>{key==='documentDate'&&result.automaticReading?.needsDeliveryReview?'Ship date':f.label}</b><br/>{f.value}</span><button type="button" disabled={disabled} onClick={()=>onField(key)}>Edit</button></div>)}</div>:null}
    {mode!=='reading'&&!chooseDelivery&&group.kind==='bol'&&shortDate?<div className={styles.value}>
      <span><b>Document date</b><br/>{shortDate}</span>
      <button type="button" disabled={disabled} onClick={()=>onField('documentDate')}>Check date</button>
    </div>:null}
    {mode==='reading'?<button type="button" onClick={()=>controller.current?.abort()}>Stop reading</button>:null}
    {mode==='attention'&&!chooseDelivery&&!checkedDelivery&&!choices.length?<><button type="button" disabled={disabled} onClick={()=>{setMode('reading');setMessage('Reading and checking the original…');setRetry(v=>v+1);}}>Read again</button>{!focus?<button type="button" disabled={disabled} onClick={()=>setMode('legacy')}>Check details</button>:null}</>:null}
    {!focus&&mode==='done'&&!chooseDelivery&&!checkedDelivery&&!choices.length&&!result.automaticReading?.ready?<button type="button" disabled={disabled} onClick={()=>setMode('legacy')}>Check unclear details</button>:null}
  </section>;
}
