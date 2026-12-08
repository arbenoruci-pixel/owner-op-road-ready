'use client';

import React,{useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal,rows,usd,appointment} from './portalData.js';
import {rpc,api,docFields,useRead} from './Step3Workspace.jsx';
import CompanyDocumentViewer,{namedOriginal,companyDocument} from './CompanyDocumentViewer.jsx';
import InvoiceRateUpload from './InvoiceRateUpload.jsx';
import InvoiceWizard,{RateEvidence} from './InvoiceWizard.jsx';
import {invoiceReview} from './officeInvoices.js';
import {invoiceSteps,invoiceDay} from './invoiceSteps.js';
import css from './invoiceReview.module.css';

const detailFields='id,operator_id,status,gross_cents,broker_name,load_number,billing_channel,load_type,actual_delivery_date,final_pod_id,pickup_address,delivery_address,cancelled_at';
const routeKey=route=>JSON.stringify(route.map(s=>[s.key,s.kind,s.number,s.address,s.terminalWorkflow,Boolean(s.doneAt),s.pods?.map(p=>p.id)]));
async function sourceData(client,id,operatorId){
  let query=client.from('rr_lease_loads').select(detailFields).eq('id',id);
  if(operatorId)query=query.eq('operator_id',operatorId);
  const [trip,route,documents]=await Promise.all([
    query.single(),
    rpc(client,'rr_lease_driver_route',{p_load_id:id}),
    rows(client.from('rr_lease_documents').select(docFields).eq('load_id',id).eq('is_current',true).eq('is_ready',true)),
  ]);
  if(trip.error||trip.data?.id!==id||(operatorId&&operatorId!==trip.data.operator_id)||!Array.isArray(route)||!Array.isArray(documents))throw Error('Reopen this load to check its documents.');
  const current=documents.filter(d=>d.load_id===id&&d.is_ready&&d.is_current);
  const rates=current.filter(d=>d.kind==='ratecon');
  return {load:trip.data,route,documents:current,ratecon:rates.length===1?rates[0]:null};
}
function Marker({checked,children}){
  return <span className={css.marker} data-checked={checked?'yes':'no'} aria-hidden="true">{checked?'✓':children}</span>;
}
function FileDecision({doc,group,model,draft,busy,save}){
  const [reject,setReject]=useState(false);
  const [reason,setReason]=useState('');
  const [slot,choose]=useState(group.delivery||'');
  const existing=draft.deliveries?.assignments?.find(x=>x.delivery===Number(slot));
  const [replace,setReplace]=useState(false);
  const needsReplace=existing&&existing.document_id!==doc.document_id;
  const final=Number(slot)===model.total;
  return <div className={css.decision}>
    {reject?<><label>Why is this file unsuitable?
      <select value={reason} onChange={e=>setReason(e.target.value)}>
        <option value="">Choose a reason</option>
        {['Receipt only','Duplicate file','Wrong load','Missing signature','Unreadable scan','Other'].map(v=><option key={v}>{v}</option>)}
      </select></label>
      <form onSubmit={e=>{e.preventDefault();const value=reason==='Other'?new FormData(e.currentTarget).get('reason').trim():reason;
        if(value)save(c=>api(c,'pod/review',{documentId:doc.document_id,approve:false,setAsFinalPod:false,reason:value}));}}>
        {reason==='Other'&&<input aria-label="Reason" name="reason" required maxLength={800} placeholder="Enter reason"/>}
        <div className={css.actions}><button className={css.reject} disabled={busy||!reason}>Reject POD</button>
        <button type="button" disabled={busy} onClick={()=>setReject(false)}>Cancel</button></div>
      </form></>:<>
      {!doc.linked&&model.total>1&&<label>Confirm delivery<select value={slot} onChange={e=>{choose(Number(e.target.value));setReplace(false);}}>
        <option value="">Choose delivery</option>{model.groups.filter(g=>g.delivery).map(g=><option key={g.delivery} value={g.delivery}>Delivery {g.delivery}{g.final?' · Final':''}</option>)}
      </select></label>}
      {needsReplace&&<label className={css.check}><input type="checkbox" checked={replace} onChange={e=>setReplace(e.target.checked)}/>Replace proof for delivery {slot}</label>}
      <div className={css.actions}>
        <button type="button" className={css.approve} disabled={busy||!slot||!doc.sha256||(needsReplace&&!replace)}
          onClick={()=>save(async client=>{
            const linked=await rpc(client,'rr_company_confirm_pod',{p_load_id:draft.load_id,p_document_id:doc.document_id,
              p_sha256:doc.sha256,p_delivery:Number(slot),p_total:model.total,p_previous_document_id:existing?.document_id||null});
            if(linked!==true)throw Error('Refresh to confirm the delivery.');
          })}>{busy?'Saving…':(final?'Approve final POD':'Approve POD '+slot)}</button>
        <button type="button" className={css.reject} disabled={busy} onClick={()=>setReject(true)}>Reject</button>
      </div>
    </>}
  </div>;
}

export default function InvoiceReview({draft,onOpenOriginal,onRefresh,mailAction,coverageAction,preview,children}){
  const client=usePortalClient();
  const [file,setFile]=useState(null),[selected,select]=useState(''),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[seen,setSeen]=useState(new Set()),[version,bump]=useState(0);
  const [date,setDate]=useState('');
  const [uploadStage,setUploadStage]=useState('');
  const [checkingFile,setCheckingFile]=useState(null);
  const lock=useRef(false),opener=useRef(null),verifyButton=useRef(null),nextPod=useRef(null),dateField=useRef(null);
  const {phase,label,number}=invoiceReview(draft,draft.officeBilling);
  const recorded=phase==='recorded'||phase==='correction';
  const source=useRead(async()=>preview?{}:{...await sourceData(client,draft.load_id,draft.operatorId),version},[client,draft.load_id,preview,version]);
  const refreshing=!source.error&&source.value?.version!==version;
  const {load,route=[],documents=[],ratecon}=source.value||{};
  const checking=checkingFile?.loadId===draft.load_id&&Boolean(checkingFile);
  const uncertain=checking&&(!ratecon||ratecon.id!==checkingFile.id||ratecon.sha256!==checkingFile.hash);
  const model=invoiceSteps(draft,route);
  const {total,verifiedCount,groups,rate}=model;
  const amount=draft.gross_cents??load?.gross_cents;
  const blocked=phase==='unknown'||draft.officeBilling?.source==='factoring'||draft.officeBilling?.can_edit===false;
  const safe=Boolean(load&&load.load_number===draft.load_number&&load.broker_name===draft.broker_name&&
    load.billing_channel==='FIRSTLINE_FACTORED'&&!load.cancelled_at&&model.validRoute&&!model.conflict);
  const invoices=documents.filter(doc=>doc.kind==='invoice');
  const filed=invoices.length>0;
  const duplicateRates=documents.filter(doc=>doc.kind==='ratecon').length>1;
  const work=!uncertain&&!filed&&safe&&!recorded&&!preview&&!blocked&&Boolean(onRefresh);
  const ready=work&&phase==='ready'&&ratecon;
  const needsRate=Boolean(work&&ratecon&&!rate&&!ready);
  const reviewedRate=needsRate&&seen.has(ratecon.id+'|'+ratecon.sha256);
  const drops=total+' '+(total===1?'delivery':'deliveries');
  async function viewInvoice(e,doc){
    if(lock.current)return;
    opener.current=e.currentTarget;lock.current=true;setBusy(true);setError('');
    try{setFile({file:namedOriginal(await loadOriginal(client,doc),doc.file_name),shownId:doc.id});}
    catch{setError('Could not open this invoice. Refresh and check the original.');}
    finally{lock.current=false;setBusy(false);}
  }
  const [dirty,setDirty]=useState(false);
  async function show(e,doc,isRate=false,originalOnly=false){
    if(lock.current)return;
    const id=isRate?doc.id:doc.document_id;
    opener.current=e.currentTarget;
    lock.current=true;setBusy(true);setError('');
    try{
      const blob=isRate?await loadOriginal(client,doc):await onOpenOriginal(id);
      const original=namedOriginal(blob,doc.file_name);
      const viewer=preview||originalOnly?{file:original}:await companyDocument(client,{id,kind:isRate?'ratecon':'pod'},original);
      setFile({...viewer,shownId:id});
      select(id);
      if(!viewer.corrected)setSeen(old=>new Set([...old,isRate?id+'|'+doc.sha256:id]));
    }catch(cause){setError(cause.message||'Could not open this file.');}
    finally{lock.current=false;setBusy(false);}
  }
  async function save(run){
    if(lock.current||!work)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const now=await sourceData(client,draft.load_id,draft.operatorId);
      if(routeKey(now.route)!==routeKey(route)||now.load.gross_cents!==load.gross_cents||
        now.ratecon?.id!==ratecon?.id||now.ratecon?.sha256!==ratecon?.sha256||now.load.final_pod_id!==load.final_pod_id||
        now.load.load_number!==load.load_number||now.load.broker_name!==load.broker_name)
        throw Error('The load changed. Refresh before approving.');
      await run(client);onRefresh();
    }catch(e){setError(e.message||'Refresh and check the last decision.');}
    finally{lock.current=false;setBusy(false);}
  }
  const canFinish=work&&model.finalNeeded&&rate&&verifiedCount===total&&!model.pending&&load.final_pod_id&&
    draft.deliveries?.covered?.some(s=>s.delivery===total&&s.document_id===load.final_pod_id)&&
    !route.some(s=>s.terminalWorkflow&&!s.doneAt);
  const reviewNext=work&&ratecon&&!duplicateRates&&rate&&model.nextFile&&onOpenOriginal;
  return <div className={css.body} data-operator-update-pending={busy||undefined}>
    {!ready&&<>
    <div className={css.hero}>
      <div><small>{recorded?'Invoice':'Freight total'}</small><strong>{amount>0?usd(draft.officeBilling?.invoice_total_cents??amount):'Check rate'}</strong></div>
      <span data-tone={recorded?'blue':ready?'green':'amber'}>{recorded?label:filed?'PDF on file':blocked?'Check billing':'In review'}</span>
    </div>
    <p className={css.driver}>{draft.driver_name}{number&&' · '+number}</p>
    {recorded&&<p className={css.note}>Invoice already recorded.{phase==='correction'?' Review the new file separately.':''}</p>}
    </>}
    {checking&&refreshing&&<p role="status">Checking saved PDF…</p>}
    {source.error&&<p role="alert">{source.error}</p>}
    {uncertain&&!refreshing&&<div role="alert">
      Could not confirm the saved PDF. Check this load before uploading again.
      <button type="button" onClick={()=>bump(v=>v+1)}>Check again</button>
    </div>}
    {error&&!needsRate&&<p role="alert">{error}</p>}
    {blocked&&!recorded&&!preview&&<p className={css.notice}>Refresh to verify billing. Check Sent Items before preparing this invoice.</p>}
    {filed&&<>
      {!recorded&&<p className={css.notice}>An invoice PDF is already on this load. Check Hotmail Sent Items before updating Billing.</p>}
      {invoices.map(doc=><button className={css.primary} type="button" key={doc.id} disabled={busy}
        onClick={e=>viewInvoice(e,doc)}>{invoices.length===1?'View existing invoice':'View '+doc.file_name}</button>)}
    </>}
    {ready&&<InvoiceWizard key={version} onView={show} client={client} draft={draft} load={load} documents={documents} ratecon={ratecon} onRefresh={onRefresh}/>}
    {!ready&&<>
    {work&&ratecon&&<div className={css.savedFile} data-pending={needsRate||undefined} role="status">
      <div data-tone={rate?'green':'blue'}>{rate&&<span aria-hidden="true">✓ </span>}<b>Saved</b> · Rate confirmation · #{load.load_number}</div>
      <small>{ratecon.file_name}</small>
      {needsRate&&<small>{reviewedRate?'Verify the amount and delivery count to file this PDF for billing.':'Check the amount and load number on the signed PDF. Close it to verify the rate here.'}</small>}
    </div>}
    {work&&ratecon&&<RateEvidence key={version} client={client} ratecon={ratecon} load={load}/>}
    {work&&!ratecon&&uploadStage&&<div role="status" className={css.notice}>
      {uploadStage==='PDF selected'?'Not saved yet. Review the PDF, then tap Attach rate con.':uploadStage}
    </div>}
    {reviewNext?<button type="button" className={css.primary} disabled={busy}
      onClick={()=>nextPod.current?.click()}>{model.hint}<span aria-hidden="true"> ›</span></button>:
      canFinish?<button type="button" className={css.primary} disabled={busy}
        onClick={()=>{dateField.current?.scrollIntoView({block:'center'});dateField.current?.focus();}}>Review delivery date</button>:
      !needsRate&&!uncertain&&!recorded&&!filed&&!blocked&&load&&!(work&&!ratecon&&uploadStage)&&<div className={css.notice}>{!safe?'Check the broker, load and delivery count before continuing.':
      duplicateRates?'Multiple rate confirmations. Check the latest signed copy in Intake.':
      !ratecon?'Missing rate confirmation. Add the signed PDF for #'+load.load_number+'.':model.hint||'Review the load documents.'}</div>}
    {load&&!uncertain&&<div className={css.rate}>
      <Marker checked={rate||recorded}>$</Marker>
      <div><b>Rate confirmation</b><small>{recorded?'On file':rate?'Rate verified':amount>0?usd(amount)+' · '+drops:'Check the broker amount'}</small></div>
      {ratecon?(needsRate&&!reviewedRate?null:<button type="button" disabled={busy} onClick={e=>show(e,ratecon,true)}>View</button>):<small>{duplicateRates?'Multiple files':uploadStage||'Missing PDF'}</small>}
    </div>}
    {work&&!ratecon&&!duplicateRates&&(!load.pickup_address?.trim()||!load.delivery_address?.trim())&&
      <p role="alert">Add the missing {load.pickup_address?.trim()?'delivery':'pickup'} address in Intake before attaching the PDF.</p>}
    {work&&!ratecon&&!duplicateRates&&load.pickup_address?.trim()&&load.delivery_address?.trim()&&<InvoiceRateUpload key={load.id} client={client} load={load} total={total}
      onStage={setUploadStage} onAttached={(id,hash)=>{setCheckingFile({loadId:load.id,id,hash});bump(v=>v+1);}}/>}
    {needsRate&&(reviewedRate?
      <button ref={verifyButton} className={css.primary} type="button" disabled={busy||!(load.gross_cents>0)} onClick={()=>save(async c=>{
        if(await rpc(c,'rr_company_confirm_rate',{p_load_id:load.id,p_document_id:ratecon.id,p_sha256:ratecon.sha256,p_gross_cents:load.gross_cents,p_total:total})!==true)throw Error('Refresh the invoice to check whether the rate was verified.');
      })}>{busy?'Checking…':'Verify rate · '+usd(load.gross_cents)}</button>:
      <button className={css.primary} type="button" disabled={busy} onClick={e=>show(e,ratecon,true,true)}>Review signed PDF</button>)}
    {needsRate&&error&&<p role="alert">{error}</p>}
    <div className={css.proofs}><b>{recorded?'Delivery files':'Signed PODs'}</b><small>{recorded?(draft.notifications||[]).length+((draft.notifications||[]).length===1?' file':' files'):
        total?verifiedCount+' of '+total+' verified':'Check delivery count'}</small></div>
    {!recorded&&total>0&&<div className={css.track} aria-hidden="true">{groups.filter(g=>g.delivery).map(g=><i key={g.delivery} data-ok={g.verified}/>)}</div>}
    {!recorded&&!filed&&model.pending>0&&<small data-tone="amber">{model.pending} {model.pending===1?'file needs':'files need'} review before sending. Open each POD, then close the preview to approve or reject it.</small>}
    {groups.map(g=><div key={g.delivery||'unfiled'} className={css.group}>
      <div className={css.line}><Marker checked={g.verified&&!recorded}>{g.delivery||'?'}</Marker>
        <div><b>{g.delivery?'Delivery '+g.delivery:'Unassigned files'}{g.final&&total>1?' · Final':''}</b>
        <small>{g.place||(!g.files.length?(g.verified?'Verified':recorded?'See files below':'POD missing'):g.files.length>1?g.files.length+' files':'')}</small></div>
        <strong data-tone={g.verified?'green':recorded?'blue':'amber'}>{recorded?(g.files.length?'Filed':'') :g.verified?'Verified':g.files.length?'Review':'Missing'}</strong>
      </div>
      {g.files.map((doc,i)=>{
        const id=doc.document_id,open=selected===id;
        const pending=doc.review_status==='PENDING'&&!doc.addendum;
        const dateText=doc.received_at?appointment(doc.received_at,'America/Chicago'):'';
        return <div key={id} className={css.file}>
          {onOpenOriginal&&<button type="button" ref={doc===model.nextFile?nextPod:null} disabled={busy} aria-label={'Open POD file '+(i+1)+' for '+(g.delivery?'delivery '+g.delivery:'review')}
            onClick={e=>show(e,doc)}>
            <span>{g.files.length>1?'File '+(i+1):'View POD'}{dateText&&<small>{dateText}</small>}</span>
            {pending&&<small data-tone="amber">Needs review</small>}
            <span>{doc.addendum?'Correction':doc.review_status==='REJECTED'?'Rejected':open?'Reopen':'Open'} ›</span>
          </button>}
          {open&&<small className={css.filename}>{doc.file_name}</small>}
          {work&&open&&pending&&(!seen.has(id)?
            <button type="button" onClick={e=>show(e,doc,false,true)}>Check original before approval</button>:
            <FileDecision doc={doc} group={g} model={model} draft={draft} busy={busy} save={save}/>)}
          {work&&doc.verified_for_billing&&!doc.assigned&&!doc.addendum&&coverageAction?.(doc)}
          {doc.addendum&&<small>Post-billing correction</small>}
          {doc.status==='review'&&<><small>Check Hotmail before retrying</small>{mailAction?.(doc)}</>}
          {open&&doc.status==='accepted'&&<small>Office notification · Accepted by Outlook</small>}
        </div>;
      })}
    </div>)}
    {canFinish&&<form className={css.finish} onSubmit={e=>{e.preventDefault();if(!date||date>invoiceDay())return;
      save(c=>rpc(c,'rr_lease_step3_finalize',{p_load_id:load.id,p_delivery_date:date,p_reason:'Owner confirmed all '+total+' deliveries and actual delivery date on the signed proofs.'}));}}>
      <label>Actual delivery date<input ref={dateField} type="date" required max={invoiceDay()} value={date} onChange={e=>setDate(e.target.value)}/></label>
      <small>Confirm all stops to continue to invoice charges. For leased drivers, this also allocates the load to settlement.</small>
      <button className={css.primary} type="submit" disabled={!date||busy}>Confirm delivery &amp; allocate settlement</button>
    </form>}
    {!recorded&&!filed&&Boolean(children)&&<details className={css.more}><summary>Draft &amp; review details</summary>
      {(rate||preview)?children:<small>Confirm the rate to preview the invoice amount.</small>}{(draft.blocking_reasons||[]).map(r=><p key={r}>{r}</p>)}</details>}
    </>}
    {file&&<CompanyDocumentViewer {...file} onChange={()=>setDirty(true)} onClose={()=>{
      setFile(null);if(dirty){bump(v=>v+1);setDirty(false);}
      requestAnimationFrame(()=>{
        if(file.shownId===ratecon?.id&&verifyButton.current){
          verifyButton.current.focus({preventScroll:true});
          verifyButton.current.scrollIntoView({block:'center'});
          return;
        }
        opener.current?.focus();
        if(opener.current===nextPod.current)nextPod.current?.scrollIntoView({block:'center'});
      });
    }}/>}
  </div>;
}
