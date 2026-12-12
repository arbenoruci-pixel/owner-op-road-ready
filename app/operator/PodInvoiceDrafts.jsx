'use client';

import React, {useEffect, useRef, useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {rpc, useRead, ReadState, money} from './Step3Workspace.jsx';
import {PdfDialog} from './PilotRateconReview.jsx';
import {deliveryState} from './companyBilling.js';
import InvoiceReview from './InvoiceReview.jsx';
import invoice from './invoiceReview.module.css';
import {namedOriginal} from './CompanyDocumentViewer.jsx';
import {invoiceReview,invoiceQueueState,readOfficeInvoiceIndex} from './officeInvoices.js';
import {newestInvoiceFirst} from './invoiceSort.js';
import styles from './step3.module.css';

const invoiceStatuses = {
  pending_review:'Pending office review', ready:'Ready for billing review',
  factoring_recorded:'Factoring record on file', correction_review:'Correction needs office review',
};
export async function readPod(client, id) {
  const name = 'rr_lease_pod_workflow_original';
  const first = await rpc(client, name, {p_document_id:id, p_index:0});
  if (!first?.base64) throw Error('The original is unavailable for this office account.');
  const source = {
    async rpc(_, args) {
      if (args.p_index === 0) return {data:first.base64};
      const chunk = await rpc(client, name, args);
      return {data:chunk?.base64};
    },
  };
  const blob=await loadOriginal(source, {...first, id, is_ready:true, storage_backend:'database'}, name);
  return namedOriginal(blob,first.file_name);
}

export function DraftDocument({draft,preview=false,prepare=false}) {
  // Revoke and rebuild if the current source or a verified stop changes.
  return <DraftPdf key={JSON.stringify([draft,preview])} draft={draft} preview={preview} prepare={prepare}/>;
}
function DraftPdf({draft,preview,prepare}) {
  const [file,setFile] = useState(null);
  const [url,setUrl] = useState('');
  const [open,setOpen] = useState(false);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const opener = useRef(null);
  useEffect(() => {
    if (!file) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  const [requested,setRequested] = useState(false);
  const [attempt,retry] = useState(0);
  const shouldBuild=prepare||requested;
  useEffect(()=>{
    if (!shouldBuild||file) return;
    let live=true;
    setBusy(true);
    setError('');
    import('./podInvoicePdf.js').then(({buildPodInvoiceDraft})=>buildPodInvoiceDraft(draft,{preview}))
      .then(bytes=>{if(live)setFile(new Blob([bytes],{type:'application/pdf'}));})
      .catch(()=>{if(live){setOpen(false);setError('Could not prepare this draft. Try again.');}})
      .finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;};
  },[shouldBuild,attempt]);
  function openDraft(){
    if(error)retry(n=>n+1);
    setRequested(true);
    setOpen(true);
  }
  return <div className={styles.row}>
    <button type="button" aria-haspopup="dialog" ref={opener} disabled={busy} onClick={openDraft}>
      {busy ? 'Preparing PDF…' : 'View draft invoice'}
    </button>
    {file && url && <a href={url} download={'DRAFT-Narta-' + draft.draft_id + '.pdf'}>Download draft PDF</a>}
    {file && open && <PdfDialog heading="Freight invoice draft" cachedBlob={file} onClose={() => {
      setOpen(false);
      requestAnimationFrame(() => opener.current?.focus());
    }}/>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function DeliveryCoverage({draft,document,onRecord}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const current = draft.deliveries?.covered || [];
  const assignments = draft.deliveries?.assignments || current;
  const total = draft.deliveries?.total;
  const covered = current.find(s => s.document_id === document.document_id);
  if (covered) return <small>Verified proof for delivery {covered.delivery} of {total}.</small>;
  return <details className={styles.panel}><summary>Assign verified POD to a delivery</summary>
    <form className={styles.detail} onSubmit={async e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const delivery = Number(form.get('delivery')), count = Number(form.get('total'));
      const previous = assignments.find(s => s.delivery === delivery);
      if (delivery > count) {setError('The delivery number exceeds the total.');return;}
      if (previous && !form.has('replace')) {setError('Confirm replacement of the existing proof for this delivery.');return;}
      setBusy(true); setError('');
      try {await onRecord(draft.load_id, delivery, count, document.document_id, previous?.document_id || null);}
      catch (cause) {setError(cause.message || 'Could not save the delivery.');}
      finally {setBusy(false);}
    }}>
      <label>Delivery number<input type="number" name="delivery" min="1" max={total || 100} step="1" required/></label>
      <label>Total deliveries on rate confirmation<input type="number" name="total" min="1" max="100" step="1" required defaultValue={total ?? ''} readOnly={!!total}/></label>
      {assignments.length > 0 && <label className={styles.checkbox}><input type="checkbox" name="replace"/>Replace prior proof if this delivery has one</label>}
      <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record delivery coverage'}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

function MailReconciliation({documentId,onResolve}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const lock = useRef(false);
  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    const fields = new FormData(event.currentTarget);
    const outcome = fields.get('outcome'), reference = fields.get('reference').trim();
    if (!['received','declined'].includes(outcome) || reference.length < 5) {
      setError('Select a confirmed outcome and enter its evidence reference.');
      return;
    }
    lock.current = true;
    setBusy(true); setError('');
    try {await onResolve(documentId,outcome === 'received',reference);}
    catch (cause) {setError(cause.message || 'Could not record the mail outcome.');}
    finally {lock.current = false;setBusy(false);}
  }
  return <details className={styles.panel}>
    <summary>Resolve Hotmail notification</summary>
    <form className={styles.detail} onSubmit={submit}>
      <p>Search the mailbox for <strong>{'RR-POD-' + documentId}</strong>. A retry requires a provider report confirming the message was declined.</p>
      <label>Verified outcome<select name="outcome" defaultValue="" required>
        <option value="" disabled>Select confirmed outcome</option>
        <option value="received">Receipt confirmed in Hotmail</option>
        <option value="declined">Provider confirmed non-acceptance · queue retry</option>
      </select></label>
      <label>Mailbox or provider evidence reference<input name="reference" required minLength={5} maxLength={400}/></label>
      <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record confirmed outcome'}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

function DraftCard({draft,preview,focused,onOpenOriginal,onRecordCoverage,onRefresh,onResolveMail,testOnly}) {
  const {phase}=invoiceReview(draft,draft.officeBilling);
  const status=invoiceQueueState(draft),label=status.label;
  const amount=draft.officeBilling?.invoice_total_cents??draft.gross_cents??draft.load_gross_cents;
  const [expanded,setExpanded]=useState(Boolean(focused));
  const working=Boolean(draft.draft_id)&&!draft.invoice_pdf_saved&&['ready','pending_review'].includes(draft.status)&&phase!=='recorded';
  return <details className={invoice.card} open={expanded} onToggle={e=>{
    if(e.target===e.currentTarget)setExpanded(e.currentTarget.open);
  }}><summary className={invoice.title}>
    <span><strong>{draft.broker_name} · #{draft.load_number}</strong>
      <small>{draft.driver_name}{draft.actual_delivery_date?' · '+draft.actual_delivery_date:''}</small>
      <small data-delivery={!preview&&phase==='recorded'&&draft.officeBilling?.load_id===draft.load_id?deliveryState(draft.officeBilling):undefined}>{testOnly?'Ready to review':preview?invoiceStatuses[draft.status]||'Office review':label}{amount>0?' · '+money(amount):''}</small></span>
  </summary>
    {expanded&&<InvoiceReview draft={draft} onOpenOriginal={onOpenOriginal} onRefresh={onRefresh} preview={preview} focused={focused} testOnly={testOnly}
      mailAction={onResolveMail?doc=><MailReconciliation documentId={doc.document_id} onResolve={onResolveMail}/>:null}
      coverageAction={onRecordCoverage?doc=><DeliveryCoverage draft={draft} document={doc} onRecord={onRecordCoverage}/>:null}>
      {working&&(preview||phase!=='unknown')&&<DraftDocument draft={draft} preview={preview}/>}
    </InvoiceReview>}
  </details>;
}

export function PodInvoiceDrafts({drafts,preview=false,focused=false,activeLoad,onOpenOriginal,onRecordCoverage,onRefresh,onResolveMail,testOnly}) {
  const [tab,setTab]=useState('action');
  const all=newestInvoiceFirst(drafts).filter(d=>preview||invoiceQueueState(d).queue!=='excluded');
  const groups={action:[],invoiced:[],paid:[]};
  for(const draft of all){const group=invoiceQueueState(draft).queue;if(groups[group])groups[group].push(draft);}
  groups.action.sort((a,b)=>invoiceQueueState(a).rank-invoiceQueueState(b).rank);
  const visible=focused||preview?all:groups[tab];
  return <section aria-label="Freight invoice drafts" className={invoice.list}>
    <h2>{focused?'Invoice':'Invoices'}</h2>
    {!focused&&!preview&&<div className={invoice.queueTabs} role="group" aria-label="Filter invoices">
      {[['action','Needs action'],['invoiced','Invoiced'],['paid','Paid']].map(([key,label])=>
        <button key={key} type="button" aria-pressed={tab===key} onClick={()=>setTab(key)}>
          <b>{groups[key].length}</b><span>{label}</span>
        </button>)}
    </div>}
    {!visible.length&&<p>{focused?'No invoice record for this load. Check delivery documents.':tab==='action'?'No invoices need action.':tab==='paid'?'No recorded payments.':'No invoiced loads.'}</p>}
    {visible.map(draft=><DraftCard key={draft.load_id} draft={draft} preview={preview} focused={focused||draft.load_id===activeLoad}
      onOpenOriginal={onOpenOriginal} onRecordCoverage={onRecordCoverage} onRefresh={onRefresh&&((message)=>onRefresh(message,draft.load_id))} onResolveMail={onResolveMail} testOnly={testOnly}/>)}
  </section>;
}

export default function CarrierPodInvoiceInbox({refresh,done,loadId,onClear,operatorId,testOnly=false}) {
  const client = usePortalClient();
  const [review,setReview]=useState(null);
  function refreshInvoice(message,id){
    setReview({id,message:typeof message==='string'?message:''});
    done();
  }
  const state = useRead(() => readOfficeInvoiceIndex(client,loadId||null), [client,refresh,loadId]);
  const loadDocs = id => readPod(client,id);
  const resolveMail = async (documentId,hasReceipt,reference) => {
    const changed = await rpc(client,'rr_lease_pod_mail_reconcile',{
      p_document:documentId,p_has_receipt:hasReceipt,p_reference:reference,
    });
    if (!changed) throw Error('This notice has changed. Refresh to see the latest mail status.');
    done();
  };
  const record = async (id,delivery,total,document,previous) => {
    await rpc(client,'rr_lease_pod_cover_delivery',{
      p_load_id:id, p_delivery:delivery, p_total:total, p_document_id:document, p_previous_document_id:previous,
    });
    done();
  };
  return <div className={styles.stack}>

    {review?.message&&<p role="alert">{review.message}</p>}
    <ReadState state={state}>{drafts => <>
      <PodInvoiceDrafts drafts={operatorId?drafts.filter(d=>d.load_id===loadId).map(d=>({...d,operatorId})):drafts} focused={!!loadId} testOnly={testOnly} onOpenOriginal={loadDocs} onRecordCoverage={record} activeLoad={review?.id} onRefresh={refreshInvoice} onResolveMail={resolveMail}/>
      {loadId&&onClear&&<div className={invoice.list}><button className={invoice.index} type="button" onClick={onClear}>All invoices ›</button></div>}

    </>}</ReadState>
  </div>;
}
