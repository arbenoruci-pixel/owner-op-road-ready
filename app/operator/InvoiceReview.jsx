'use client';

import React,{useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal,rows,usd,appointment} from './portalData.js';
import {rpc,api,docFields,useRead} from './Step3Workspace.jsx';
import CompanyDocumentViewer,{namedOriginal,companyDocument} from './CompanyDocumentViewer.jsx';
import InvoiceRateUpload from './InvoiceRateUpload.jsx';
import {deliveryState} from './companyBilling.js';
import FirstLineDelivery,{deliveryTone} from './FirstLineDelivery.jsx';
import InvoiceWizard,{RateEvidence} from './InvoiceWizard.jsx';
import SavedInvoiceActions from './SavedInvoiceActions.jsx';
import {canSignSavedRate,checkSavedInvoiceForEmail} from './savedInvoice.js';
import RateSignatureEditor from './RateSignatureEditor.jsx';
import {invoiceSource,packetStatus,canStart} from './invoiceWizard.js';
import {saveCompanyScan} from './companyScanStore.js';
import {stampRateSignature} from './rateInvoiceSignature.js';
import {invoiceReview,withOfficeBilling} from './officeInvoices.js';
import {invoiceSteps,invoiceDay,completedDeliveryDay,finalProofsMatch,oneTapInvoiceReady} from './invoiceSteps.js';
import css from './invoiceReview.module.css';
import {podApprovalRpc,canFileSupportingPhoto} from './podReview.js';

const detailFields='id,operator_id,status,gross_cents,broker_name,load_number,billing_channel,load_type,actual_delivery_date,final_pod_id,pickup_address,delivery_address,cancelled_at';
const routeKey=route=>JSON.stringify(route.map(s=>[s.key,s.kind,s.number,s.address,s.terminalWorkflow,s.doneAt,s.zone,s.pods?.map(p=>p.id)]));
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
function FileDecision({doc,group,model,draft,busy,save,completion}){
  const [reject,setReject]=useState(false),[supporting,setSupporting]=useState(false);
  const [reason,setReason]=useState('');
  const [slot,choose]=useState(group.delivery||'');
  const existing=draft.deliveries?.assignments?.find(x=>x.delivery===Number(slot));
  const [replace,setReplace]=useState(false);
  const needsReplace=existing&&existing.document_id!==doc.document_id;
  const final=Number(slot)===model.total;
  const finish=completion&&slot&&!existing;
  return <div className={css.decision}>
    {supporting?<>
      <p>Keep this image as a supporting photo. It will stay on the load and will not count as a signed POD.</p>
      <div className={css.actions}>
        <button type="button" disabled={busy} onClick={()=>save(async client=>{
          const kept=await rpc(client,'rr_company_file_supporting_photo',{p_load_id:draft.load_id,p_document_id:doc.document_id,p_sha256:doc.sha256,p_total:model.total});
          if(kept!==true)throw Error('Refresh to check the photo classification.');
        })}>Confirm supporting photo</button>
        <button type="button" disabled={busy} onClick={()=>setSupporting(false)}>Cancel</button>
      </div>
    </>:reject?<><label>Why is this file unsuitable?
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
      {finish&&completion}
      <div className={css.actions}>
        <button type="button" className={css.approve} disabled={busy||!slot||!doc.sha256||(needsReplace&&!replace)}
          onClick={()=>save(async client=>{
            const linked=await rpc(client,podApprovalRpc(doc),{p_load_id:draft.load_id,p_document_id:doc.document_id,
              p_sha256:doc.sha256,p_delivery:Number(slot),p_total:model.total,p_previous_document_id:existing?.document_id||null});
            if(linked!==true)throw Error('Refresh to confirm the delivery.');
          },finish?{delivery:Number(slot),id:doc.document_id}:null)}>{busy?'Saving…':(final?'Approve final POD':'Approve POD '+slot)}</button>
        {canFileSupportingPhoto(doc)&&<button type="button" disabled={busy} onClick={()=>setSupporting(true)}>Keep as supporting photo</button>}
        {doc.source_kind==='driver_upload'&&<button type="button" className={css.reject} disabled={busy} onClick={()=>setReject(true)}>Reject</button>}
      </div>
    </>}
  </div>;
}

export default function InvoiceReview({draft,onOpenOriginal,onRefresh,mailAction,coverageAction,preview,focused,children}){
  const client=usePortalClient();
  const [file,setFile]=useState(null),[selected,select]=useState(''),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[seen,setSeen]=useState(new Set()),[version,bump]=useState(0);
  const [editedDay,setDate]=useState(null),[reading,setReading]=useState(null);
  const [uploadStage,setUploadStage]=useState('');
  const [checkingFile,setCheckingFile]=useState(null);
  const [signatureEditor,setSignatureEditor]=useState(null),[signatureNotice,setSignatureNotice]=useState('');
  const lock=useRef(false),opener=useRef(null),verifyButton=useRef(null),nextPod=useRef(null),dateField=useRef(null);
  const {phase,label,number}=invoiceReview(draft,draft.officeBilling);
  const recorded=phase==='recorded'||phase==='correction';
  const delivery=draft.officeBilling?.load_id===draft.load_id&&deliveryState(draft.officeBilling);
  const source=useRead(async()=>preview?{}:{...await sourceData(client,draft.load_id,draft.operatorId),version},[client,draft.load_id,preview,version]);
  const refreshing=!source.error&&source.value?.version!==version;
  const {load,route=[],documents=[],ratecon}=source.value||{};
  const checking=checkingFile?.loadId===draft.load_id&&Boolean(checkingFile);
  const uncertain=checking&&(!ratecon||ratecon.id!==checkingFile.id||ratecon.sha256!==checkingFile.hash);
  const model=invoiceSteps(draft,route);
  const {total,verifiedCount,groups,rate}=model;
  const amount=draft.officeBilling?.invoice_total_cents??draft.gross_cents??load?.gross_cents;
  const blocked=phase==='unknown'||draft.officeBilling?.source==='factoring'||draft.officeBilling?.can_edit===false||['sending','review','accepted'].includes(draft.packet_status);
  const safe=Boolean(load&&load.load_number===draft.load_number&&load.broker_name===draft.broker_name&&
    load.billing_channel==='FIRSTLINE_FACTORED'&&!load.cancelled_at&&model.validRoute&&!model.conflict);
  const invoices=documents.filter(doc=>doc.kind==='invoice');
  const filed=invoices.length>0;
  const duplicateRates=documents.filter(doc=>doc.kind==='ratecon').length>1;
  const work=Boolean(draft.draft_id)&&!uncertain&&!filed&&safe&&!recorded&&!preview&&!blocked&&Boolean(onRefresh);
  const signExisting=!preview&&!refreshing&&!source.error&&invoices.length===1&&canSignSavedRate(load,draft.officeBilling,invoices[0],ratecon);
  const canSignRate=Boolean(work||signExisting);
  const ready=work&&phase==='ready'&&ratecon;
  const needsRate=Boolean(work&&ratecon&&!rate&&!ready);
  const reviewedRate=needsRate&&seen.has(ratecon.id+'|'+ratecon.sha256);
  const read=ratecon&&reading?.id===ratecon.id&&reading.sha256===ratecon.sha256?reading:null;
  const conflict=read&&(read.loadMismatch||Boolean(read.cents&&read.cents!==load.gross_cents));
  const manual=read&&(!read.cents||read.source!=='pdf'||read.corrected);
  const suggestedDay=completedDeliveryDay(route);
  const maxDay=invoiceDay();
  const date=editedDay??(suggestedDay<=maxDay?suggestedDay:'');
  const drops=total+' '+(total===1?'delivery':'deliveries');
  async function beginRateSignature(){
    if(!canSignRate||!ratecon||lock.current||refreshing)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const [access,identity]=await Promise.all([packetStatus(client,load.id),client.auth.getUser()]);
      if(!access.owner||(!signExisting&&!canStart(access))||identity.error||!identity.data?.user?.id)throw Error('Sign in as the company owner to add your signature.');
      if(signExisting)await checkSavedInvoiceForEmail(client,load,invoices[0],draft.officeBilling);
      const current=await invoiceSource(client,ratecon);
      if(current.file.type!=='application/pdf')throw Error('Choose a PDF rate confirmation.');
      setFile(null);setSignatureEditor({...current,ownerId:identity.data.user.id,document:ratecon,existingInvoice:signExisting?invoices[0]:null});
    }catch(e){setError(e.message||'Could not open the rate confirmation.');}
    finally{lock.current=false;setBusy(false);}
  }
  async function applyRateSignature(stamp,pageCount){
    const editor=signatureEditor;
    if(!editor||!canSignRate||lock.current)throw Error('Reopen the rate confirmation.');
    lock.current=true;setBusy(true);
    try{
      const [fresh,access,identity]=await Promise.all([sourceData(client,load.id,draft.operatorId),packetStatus(client,load.id),client.auth.getUser()]);
      if(!sameSource(fresh,Boolean(editor.existingInvoice))||!access.owner||
        (!editor.existingInvoice&&!canStart(access))||identity.data?.user?.id!==editor.ownerId||identity.error)
        throw Error('The invoice changed. Reopen the rate confirmation.');
      if(editor.existingInvoice){
        const filed=fresh.documents.filter(d=>d.kind==='invoice');
        if(filed.length!==1||filed[0].id!==editor.existingInvoice.id||filed[0].sha256!==editor.existingInvoice.sha256||
          !canSignSavedRate(fresh.load,draft.officeBilling,filed[0],fresh.ratecon))
          throw Error('The saved invoice changed. Reopen it before signing.');
        await checkSavedInvoiceForEmail(client,fresh.load,filed[0],draft.officeBilling);
      }
      const signed=await stampRateSignature(editor.file,stamp,{pageCount});
      await saveCompanyScan(client,editor.document,editor.revision,signed);
      setSignatureEditor(null);setFile(null);setReading(null);
      setSignatureNotice(editor.existingInvoice?'Signature saved. Use Resend invoice to include the updated RateCon.':'Signature saved. The updated RateCon will be included in the invoice.');
      bump(v=>v+1);
    }finally{lock.current=false;setBusy(false);}
  }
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
      const saved=documents.find(d=>d.id===id);
      if(!isRate&&['office_file','owner_upload'].includes(doc.source_kind)&&(!saved||saved.sha256!==doc.sha256))throw Error('This original changed. Refresh the load before opening it.');
      const blob=isRate?await loadOriginal(client,doc):doc.source_kind==='office_file'||doc.source_kind==='owner_upload'?await loadOriginal(client,saved):await onOpenOriginal(id);
      const original=namedOriginal(blob,doc.file_name);
      const viewer=preview||originalOnly||doc.supporting_photo?{file:original}:await companyDocument(client,{id,kind:isRate?'ratecon':'pod'},original);
      setFile({...viewer,shownId:id});
      select(id);
      if(!viewer.corrected)setSeen(old=>new Set([...old,isRate?id+'|'+doc.sha256:id]));
    }catch(cause){setError(cause.message||'Could not open this file.');}
    finally{lock.current=false;setBusy(false);}
  }
  function sameSource(now,allowFiled=false){
    return routeKey(now.route)===routeKey(route)&&now.load.gross_cents===load.gross_cents&&
      now.ratecon?.id===ratecon?.id&&now.ratecon?.sha256===ratecon?.sha256&&
      now.load.load_number===load.load_number&&now.load.broker_name===load.broker_name&&
      now.load.operator_id===load.operator_id&&now.load.actual_delivery_date===load.actual_delivery_date&&
      now.load.billing_channel===load.billing_channel&&!now.load.cancelled_at&&
      (allowFiled||!now.documents.some(d=>d.kind==='invoice'));
  }
  async function finalize(c){
    return rpc(c,'rr_lease_step3_finalize',{p_load_id:load.id,p_delivery_date:date,
      p_reason:'Owner confirmed all '+total+' deliveries and actual delivery date on the signed proofs.'});
  }
  // Re-read the committed review. A pending POD, changed source, other invoice
  // or stale proof must never allocate a settlement from an old screen.
  async function finishApproved(approval){
    const [now,rows]=await Promise.all([
      sourceData(client,draft.load_id,draft.operatorId),
      rpc(client,'rr_lease_pod_invoice_drafts',{p_after_load_id:null,p_limit:1,p_load_id:draft.load_id})
        .then(items=>withOfficeBilling(client,items)),
    ]);
    const fresh=rows[0];
    const expected=[...(draft.deliveries?.covered||[])];
    if(approval.id)expected.push({delivery:approval.delivery,document_id:approval.id});
    if(!sameSource(now)||rows.length!==1||fresh.load_id!==load.id||fresh.draft_id!==draft.draft_id||
      fresh.gross_cents!==load.gross_cents||fresh.load_number!==load.load_number||fresh.broker_name!==load.broker_name||
      fresh.status!=='pending_review'||fresh.officeBilling?.status!=='none'||!fresh.officeBilling.can_edit||
      fresh.officeBilling.revision!==draft.officeBilling.revision||fresh.officeBilling.source==='factoring'||
      fresh.officeBilling.invoice_number||fresh.invoice_number||fresh.blocking_reasons?.length!==1||
      !finalProofsMatch(fresh,now.load,now.route)||expected.length!==total||
      !expected.every(e=>fresh.deliveries.covered.some(s=>s.delivery===e.delivery&&s.document_id===e.document_id)))
      throw Error('Review the latest delivery and billing details.');
    await finalize(client);
  }
  async function save(run,approval=null,successMessage=''){
    if(lock.current||!work)return;
    lock.current=true;setBusy(true);setError('');
    let saved=false;
    try{
      const now=await sourceData(client,draft.load_id,draft.operatorId);
      if(!sameSource(now)||now.load.final_pod_id!==load.final_pod_id)
        throw Error('The load changed. Refresh before approving.');
      await run(client);
      saved=true;
      if(approval&&date&&date<=maxDay)await finishApproved(approval);
      onRefresh(successMessage);
    }catch(e){
      if(saved)onRefresh('Approval saved. '+(e.message||'Check the delivery date to finish the invoice.'));
      else setError(e.message||'Refresh and check the last decision.');
    }finally{lock.current=false;setBusy(false);}
  }
  const proofsReady=work&&finalProofsMatch(draft,load,route);
  const canFinish=proofsReady&&rate;
  const completeWithRate=needsRate&&proofsReady&&suggestedDay&&suggestedDay<=maxDay;
  const completeWithPod=work&&ratecon&&oneTapInvoiceReady(model,suggestedDay)&&suggestedDay<=maxDay;
  const oneTapPod=completeWithPod?model.nextFile:null;
  function deliveryField(combined){
    return <div className={css.finish}>
      <label>Actual delivery date<input ref={dateField} type="date" required max={maxDay} value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/></label>
      <small>{combined?'Check the date against the signed POD. Approval confirms all stops and prepares the invoice.':'Confirm all stops and the date on the signed POD to prepare the invoice.'} Leased loads are added to settlement.</small>
    </div>;
  }
  function approveRate(e){
    if(manual&&!reviewedRate)return show(e,ratecon,true,true);
    setFile(null);
    return save(async c=>{
      if(await rpc(c,'rr_company_confirm_rate',{p_load_id:load.id,p_document_id:ratecon.id,p_sha256:ratecon.sha256,p_gross_cents:load.gross_cents,p_total:total})!==true)
        throw Error('Refresh the invoice to check whether the rate was verified.');
    },completeWithRate?{}:null);
  }
  async function approveOneTapPod(){
    const doc=oneTapPod;
    if(lock.current||!doc||file?.shownId!==doc.document_id||file?.corrected||!date||date>maxDay)return;
    // The exact original has been opened and verified in this preview.
    // The server independently checks its hash and the carrier's authority.
    setFile(null);
    return save(async c=>{
      const linked=await rpc(c,podApprovalRpc(doc),{p_load_id:load.id,p_document_id:doc.document_id,
        p_sha256:doc.sha256,p_delivery:1,p_total:1,p_previous_document_id:null});
      if(linked!==true)throw Error('The POD approval was not confirmed. Refresh this load and check the original.');
    },{delivery:1,id:doc.document_id},'Signed POD approved. Delivery confirmed. Invoice ready to prepare.');
  }
  const approvalDisabled=busy||!read||conflict||!(load?.gross_cents>0)||Boolean(completeWithRate&&(!date||date>maxDay));
  const reviewNext=work&&ratecon&&!duplicateRates&&rate&&model.nextFile&&onOpenOriginal;
  return <div className={css.body} data-operator-update-pending={busy||undefined}>
    {!ready&&<>
    <div className={css.hero}>
      <div><small>{recorded?'Invoice':'Freight total'}</small><strong>{amount>0?usd(draft.officeBilling?.invoice_total_cents??amount):'Check rate'}</strong></div>
      <span data-tone={delivery&&phase==='recorded'?deliveryTone(delivery):recorded?'blue':'amber'}>{recorded?label:filed?'PDF on file':blocked?'Check billing':'In review'}</span>
    </div>
    <p className={css.driver}>{draft.driver_name}{number&&' · '+number}</p>
    {delivery&&<FirstLineDelivery billing={draft.officeBilling} showTitle={phase==='correction'} resendOptions={filed} onRefresh={preview?undefined:onRefresh}/>}
    {recorded&&(!delivery||phase==='correction')&&<p className={css.note}>Invoice already recorded.{phase==='correction'?' Review the new file separately.':''}</p>}
    </>}
    {signatureNotice&&<p role="status" data-tone="green">{signatureNotice}</p>}
    {checking&&refreshing&&<p role="status">Checking saved PDF…</p>}
    {source.error&&<p role="alert">{source.error}</p>}
    {uncertain&&!refreshing&&<div role="alert">
      Could not confirm the saved PDF. Check this load before uploading again.
      <button type="button" onClick={()=>bump(v=>v+1)}>Check again</button>
    </div>}
    {error&&!needsRate&&<p role="alert">{error}</p>}
    {!preview&&draft.settlement_week&&<small>Settlement · Week of {draft.settlement_week} · {draft.settlement_status||'Recorded'}</small>}
    {!preview&&['assigned','picked_up'].includes(draft.load_status)&&recorded&&<p className={css.note}>Invoice recorded. Confirm the actual delivery separately before settlement.</p>}
    {!preview&&!draft.draft_id&&!recorded&&<div className={css.notice}>Invoice review record missing. Check the original load and delivery paperwork before billing.</div>}
    {!preview&&!draft.draft_id&&documents.filter(d=>d.kind==='pod').map(doc=>
      <div className={css.actions} key={doc.id}><button type="button" disabled={busy} onClick={e=>viewInvoice(e,doc)}>View saved POD · {doc.file_name}</button></div>)}
    {blocked&&!recorded&&!preview&&<p className={css.notice}>Refresh to verify billing. Check Sent Items before preparing this invoice.</p>}
    {filed&&<>
      {!recorded&&<p className={css.notice}>An invoice PDF is already on this load. Check Hotmail Sent Items and your inbox for a FirstLine receipt or an Undeliverable notice before updating Billing.</p>}
      {invoices.map(doc=><SavedInvoiceActions key={[doc.id,doc.sha256,draft.officeBilling?.revision,delivery,version].join(':')}
        client={client} load={load} doc={doc} billing={draft.officeBilling} onRefresh={onRefresh} busy={busy} single={invoices.length===1} ratecon={invoices.length===1?ratecon:null}
        onView={e=>viewInvoice(e,doc)}/>)}
    </>}
    {recorded&&!filed&&load&&!source.error&&!refreshing&&<div className={css.notice}>
      <p>The invoice PDF is not saved on this load. Open the original email in Hotmail to retrieve its attachment.</p>
      <a href="https://outlook.live.com/mail/0/inbox" target="_blank" rel="noopener noreferrer">Open Hotmail</a>
    </div>}
    {ready&&<InvoiceWizard key={version} onView={show} onSignRate={beginRateSignature} signatureBusy={busy} client={client} draft={draft} load={load} documents={documents} ratecon={ratecon} onRefresh={onRefresh}/>}
    {!ready&&<>
    {work&&ratecon&&<div className={css.savedFile} data-pending={needsRate||undefined} role="status">
      <div data-tone={rate?'green':'blue'}>{rate&&<span aria-hidden="true">✓ </span>}<b>Saved</b> · Rate confirmation · #{load.load_number}</div>
      <small>{ratecon.file_name}</small>
      {needsRate&&<small>Check the load number, rate and delivery count before approval.</small>}
    </div>}
    {work&&ratecon&&<RateEvidence key={version} client={client} ratecon={ratecon} load={load} onRead={setReading}/>}
    {work&&!ratecon&&uploadStage&&<div role="status" className={css.notice}>
      {uploadStage==='PDF selected'?'Not saved yet. Review the PDF, then tap Attach rate con.':uploadStage}
    </div>}
    {reviewNext?<button type="button" className={css.primary} disabled={busy}
      onClick={()=>nextPod.current?.click()}>{completeWithPod?'Review signed POD & approve':model.hint}<span aria-hidden="true"> ›</span></button>:
      canFinish?<button type="button" className={css.primary} disabled={busy}
        onClick={()=>{dateField.current?.scrollIntoView({block:'center'});dateField.current?.focus();}}>Review delivery date</button>:
      !needsRate&&!uncertain&&!recorded&&!filed&&!blocked&&load&&!(work&&!ratecon&&uploadStage)&&<div className={css.notice}>{!safe?'Check the broker, load and delivery count before continuing.':
      duplicateRates?'Multiple rate confirmations. Check the latest signed copy in Intake.':
      !ratecon?'Missing rate confirmation. Add the signed PDF for #'+load.load_number+'.':model.hint||'Review the load documents.'}</div>}
    {load&&!uncertain&&<div className={css.rate}>
      <Marker checked={rate||recorded}>$</Marker>
      <div><b>Rate confirmation</b><small>{recorded?'On file':rate?'Rate verified':amount>0?usd(amount)+' · '+drops:'Check the broker amount'}</small></div>
      {ratecon?<button type="button" disabled={busy} onClick={e=>show(e,ratecon,true,needsRate)}>View</button>:<small>{duplicateRates?'Multiple files':uploadStage||'Missing PDF'}</small>}
    </div>}
    {canSignRate&&ratecon&&ratecon.mime_type==='application/pdf'&&<button type="button" className={css.primary} disabled={busy||refreshing} onClick={beginRateSignature}>Add Signature to RateCon</button>}
    {work&&!ratecon&&!duplicateRates&&(!load.pickup_address?.trim()||!load.delivery_address?.trim())&&
      <p role="alert">Add the missing {load.pickup_address?.trim()?'delivery':'pickup'} address in Intake before attaching the PDF.</p>}
    {work&&!ratecon&&!duplicateRates&&load.pickup_address?.trim()&&load.delivery_address?.trim()&&<InvoiceRateUpload key={load.id} client={client} load={load} total={total}
      onStage={setUploadStage} onAttached={(id,hash)=>{setCheckingFile({loadId:load.id,id,hash});bump(v=>v+1);}}/>}
    {needsRate&&<>
      {conflict&&<p role="alert">{read.loadMismatch?'The load number on this rate con does not match.':'The signed rate differs from the load amount.'} Check the original in Intake before approving.</p>}
      {!conflict&&manual&&!reviewedRate&&<small data-tone="amber">Open the signed PDF to check the amount. You can approve it inside the preview.</small>}
      {completeWithRate&&deliveryField(true)}
      <button ref={verifyButton} className={css.primary} type="button"
        disabled={approvalDisabled} onClick={approveRate}>{busy?'Saving…':'Approve rate con · '+usd(load.gross_cents)}</button>
    </>}
    {needsRate&&error&&<p role="alert">{error}</p>}
    <div className={css.proofs}><b>{recorded?'Delivery files':'Signed PODs'}</b><small>{recorded?(draft.notifications||[]).length+((draft.notifications||[]).length===1?' file':' files'):
        total?verifiedCount+' of '+total+' verified':'Check delivery count'}</small></div>
    {!recorded&&total>0&&<div className={css.track} aria-hidden="true">{groups.filter(g=>g.delivery).map(g=><i key={g.delivery} data-ok={g.verified}/>)}</div>}
    {!recorded&&!filed&&model.pending>0&&<small data-tone="amber">{completeWithPod?'Open the signed POD, check the signature, then approve it inside the preview.':`${model.pending} ${model.pending===1?'file needs':'files need'} review before sending. Open each POD, then approve or reject it.`}</small>}
    {groups.map(g=><div key={g.supporting?'supporting':g.delivery||'unfiled'} className={css.group}>
      <div className={css.line}><Marker checked={g.verified&&!recorded}>{g.delivery||'?'}</Marker>
        <div><b>{g.supporting?'Supporting photos':g.delivery?'Delivery '+g.delivery:'Unassigned files'}{g.final&&total>1?' · Final':''}</b>
        <small>{g.place||(!g.files.length?(g.verified?'Verified':recorded?'See files below':'POD missing'):g.files.length>1?g.files.length+' files':'')}</small></div>
        <strong data-tone={g.verified?'green':recorded?'blue':'amber'}>{g.supporting?'Retained':recorded?(g.files.length?'Filed':'') :g.verified?'Verified':g.files.length?'Review':'Missing'}</strong>
      </div>
      {work&&!g.verified&&g.delivery&&!g.final&&draft.deliveries.covered.length>0&&<details>
        <summary>One POD covers this delivery too</summary>
        <small>Open the verified original and confirm it proves this delivery before linking it.</small>
        {[...new Set(draft.deliveries.covered.map(x=>x.document_id))].map(id=>{
          const doc=draft.notifications.find(x=>x.document_id===id&&x.verified_for_billing);
          if(!doc)return null;
          return <div key={id}>
            <button type="button" disabled={busy} onClick={e=>show(e,doc)}>View {doc.file_name}</button>
            <button type="button" disabled={busy||!seen.has(id)} onClick={()=>save(c=>rpc(c,'rr_lease_pod_cover_delivery',{
              p_load_id:draft.load_id,p_delivery:g.delivery,p_total:total,p_document_id:id,
              p_previous_document_id:draft.deliveries.assignments?.find(x=>x.delivery===g.delivery)?.document_id||null
            }))}>Confirm this POD also covers delivery {g.delivery}</button>
          </div>;
        })}
      </details>}
      {g.files.map((doc,i)=>{
        const id=doc.document_id,open=selected===id;
        const pending=doc.review_status==='PENDING'&&!doc.addendum;
        const dateText=doc.received_at?appointment(doc.received_at,'America/Chicago'):'';
        return <div key={id} className={css.file}>
          {onOpenOriginal&&<button type="button" ref={doc===model.nextFile?nextPod:null} disabled={busy} aria-label={g.supporting?'Open supporting photo '+(i+1):'Open POD file '+(i+1)+' for '+(g.delivery?'delivery '+g.delivery:'review')}
            onClick={e=>show(e,doc)}>
            <span>{g.supporting?'View photo':g.files.length>1?'File '+(i+1):'View POD'}{dateText&&<small>{dateText}</small>}</span>
            {pending&&<small data-tone="amber">Needs review</small>}
            <span>{doc.supporting_photo?'Supporting photo':doc.addendum?'Correction':doc.review_status==='REJECTED'?'Rejected':open?'Reopen':'Open'} ›</span>
          </button>}
          {open&&<small className={css.filename}>{doc.file_name}</small>}
          {work&&open&&pending&&(oneTapPod?.document_id===id
            ? <small>Approve the signed POD inside its preview. Reopen the file above to finish.</small>
            : !seen.has(id)?<button type="button" onClick={e=>show(e,doc,false,true)}>Check original before approval</button>:
            <FileDecision doc={doc} group={g} model={model} draft={draft} busy={busy} save={save} completion={completeWithPod&&deliveryField(true)}/>)}
          {work&&doc.verified_for_billing&&!doc.assigned&&!doc.addendum&&coverageAction?.(doc)}
          {doc.addendum&&<small>Post-billing correction</small>}
          {doc.status==='review'&&<><small>Check Hotmail before retrying</small>{mailAction?.(doc)}</>}
          {open&&doc.status==='accepted'&&<small>Office notification · Accepted by Outlook</small>}
        </div>;
      })}
    </div>)}
    {canFinish&&<form className={css.finish} onSubmit={e=>{e.preventDefault();if(date&&date<=maxDay)save(finalize);}}>
      {deliveryField(false)}
      <button className={css.primary} type="submit" disabled={!date||date>maxDay||busy}>Confirm delivery &amp; allocate settlement</button>
    </form>}
    {!recorded&&!filed&&Boolean(children)&&<details className={css.more}><summary>Draft &amp; review details</summary>
      {(rate||preview)?children:<small>Confirm the rate to preview the invoice amount.</small>}{(draft.blocking_reasons||[]).map(r=><p key={r}>{r}</p>)}</details>}
    </>}
    {signatureEditor&&<RateSignatureEditor file={signatureEditor.file} ownerId={signatureEditor.ownerId} onClose={()=>setSignatureEditor(null)} onApply={applyRateSignature}/>}
    {file&&<CompanyDocumentViewer key={file.shownId+'-'+(file.corrected?'corrected':'original')} {...file}
      reviewAction={<>{canSignRate&&ratecon?.id===file.shownId&&file.file?.type==='application/pdf'&&<button type="button" disabled={busy} onClick={beginRateSignature}>Add Signature</button>}{needsRate&&file.shownId===ratecon.id&&!conflict?
        <button type="button" disabled={approvalDisabled} onClick={approveRate}>
          {read?'Approve rate con · '+usd(load.gross_cents):'Reading rate…'}{completeWithRate&&date?' · '+date:''}
        </button>
        :oneTapPod?.document_id===file.shownId&&work?
          file.corrected&&file.original?
            <button type="button" onClick={()=>{
              setSeen(previous=>new Set([...previous,file.shownId]));
              setFile(previous=>({...previous,file:previous.original,corrected:false,source:null}));
            }}>Show signed original to approve</button>
            :!file.corrected?<div className={css.viewerApproval}>
              <label>Actual delivery date
                <input type="date" value={date} max={maxDay} onChange={event=>setDate(event.target.value)}/>
              </label>
              <button type="button" disabled={busy||!date||date>maxDay} onClick={approveOneTapPod}>
                {busy?'Confirming POD…':'Approve signed POD & prepare invoice'}
              </button>
              {canFileSupportingPhoto(oneTapPod)&&<button type="button" disabled={busy} onClick={()=>{
                setFile(null);
                return save(async c=>{
                  if(await rpc(c,'rr_company_file_supporting_photo',{p_load_id:load.id,p_document_id:oneTapPod.document_id,p_sha256:oneTapPod.sha256,p_total:model.total})!==true)
                    throw Error('Refresh to check the photo classification.');
                });
              }}>Keep image as supporting photo · not a signed POD</button>}
            </div>:null:null}</>}
      onChange={()=>setDirty(true)} onClose={()=>{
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
