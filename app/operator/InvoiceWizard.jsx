'use client';
import {returnRpc} from './productReturns.js';

import {useEffect,useMemo,useRef,useState} from 'react';
import {usd} from './portalData.js';
import CompanyDocumentViewer from './CompanyDocumentViewer.jsx';
import InvoicePacket from './InvoicePacket.jsx';
import FirstLineDelivery from './FirstLineDelivery.jsx';
import {attachedReceipt,decimal,importReceipt,invoiceCents,invoiceSource,packetStatus,canStart} from './invoiceWizard.js';
import css from './invoiceWizard.module.css';
import {lumperChoiceReady} from './lumperChoice.js';
import {readDeliveryLumpers,driverLumperPrefill} from './deliveryLumper.js';
import {readLumperRate} from './lumperRate.js';
import RevisedLumperRate from './RevisedLumperRate.jsx';

// Approval refreshes the draft and remounts the review. Reuse only the last
// successful rate read for this session, after checking the bytes and revision.
const lastRate=new WeakMap();
function useReading(client,doc,load,kind){
  const [result,set]=useState(null);
  useEffect(()=>{
    if(!doc)return;
    const controller=new AbortController(),signal=controller.signal;
    (async()=>{
      const [{readInvoiceDocument},source]=await Promise.all([import('./companyInvoiceReader.js'),invoiceSource(client,doc)]);
      const key=JSON.stringify([load.id,load.load_number,doc.id,doc.sha256,source.revision,source.corrected]);
      const cached=kind==='ratecon'&&lastRate.get(client);
      const reading=cached?.key===key?cached.reading:await readInvoiceDocument(source.file,kind,{
        loadNumber:load.load_number,embedded:doc.kind==='pod',signal});
      if(signal.aborted)return;
      if(kind==='ratecon'&&reading.cents&&!reading.loadMismatch)lastRate.set(client,{key,reading});
      set({...reading,id:doc.id,sha256:doc.sha256,revision:source.revision,corrected:source.corrected});
    })().catch(()=>{if(!signal.aborted)set({id:doc.id,sha256:doc.sha256,error:true,reason:'Could not open the document. Check the file and try again.'});});
    return ()=>controller.abort();
  },[client,doc,kind,load.id,load.load_number]);
  return doc&&result?.id===doc.id&&result.sha256===doc.sha256?result:null;
}

function Evidence({result,amount}){
  if(!result)return <small role="status">Reading document…</small>;
  if(!result.cents)return <small data-tone="amber">{result.reason||'Check the amount on the original.'}</small>;
  if(result.source==='approval')return <small data-tone="green">Approved revised rate · {usd(result.cents)} · View receipt to check</small>;
  if(result.source==='driver')return <small data-tone="green">Driver reported · {usd(result.cents)} · View receipt to check</small>;
  return <small data-tone={amount&&amount!==result.cents?'amber':'green'}>
    {result.source==='ocr'?'Scan':'PDF'} · Page {result.page} · {result.label} · {usd(result.cents)}
  </small>;
}
export function RateEvidence({client,ratecon,load,onRead}){
  const result=useReading(client,ratecon,load,'ratecon');
  useEffect(()=>{if(result)onRead?.(result);},[result,onRead]);
  return <Evidence result={result} amount={load.gross_cents}/>;
}

function Steps({step}){
  return <ol className={css.steps} aria-label="Invoice steps">{['Rate & PODs','Lumper','Review'].map((title,i)=>
    <li key={title} aria-current={step===i+1?'step':undefined} data-done={step>i+1}>
      <span>{step>i+1?'✓':i+1}</span>{title}
    </li>)}</ol>;
}

const priced=row=>Boolean(row.read&&!row.read.error&&invoiceCents(row.amount));
const reviewed=row=>priced(row)&&['broker','carrier'].includes(row.payer);
const blank=doc=>({doc,amount:'',payer:'',included:false,reference:'',read:null});
function Receipt({client,load,row,update,remove,open,locked,rateApproval}){
  const {doc,read,payer}=row;
  const result=useReading(client,read?null:doc,load,'lumper');
  useEffect(()=>{
    if(result&&!read)update({read:result,amount:decimal(result.cents),reference:result.receiptReference||''});
  },[result,read]);
  const fixed=Boolean(rateApproval&&(row.reported==='carrier'||rateApproval.other_receipts?.some(r=>r.docId===doc.id)));
  const included=fixed?rateApproval.mode==='included':locked||row.included;
  return <div className={css.receipt}>
    <div className={css.row}>
      <button type="button" className={css.filename} onClick={()=>open(doc)}>{doc.file_name} ↗</button>
      {!fixed&&<button type="button" className={css.remove} aria-label={'Remove receipt '+doc.file_name} onClick={remove}>×</button>}
    </div>
    {doc.kind==='pod'&&<small>Already attached with this POD</small>}
    {row.reported&&<small data-tone="green">Delivery receipt · Driver reported {row.reported==='broker'?'broker paid':'we paid'}</small>}
    <Evidence result={read}/>
    <label>Receipt total ($)<input inputMode="decimal" autoComplete="off" placeholder="0.00" value={row.amount}
      disabled={!read||fixed} onChange={e=>update({amount:e.target.value})}/></label>
    {row.reference&&<small>Receipt #{row.reference}</small>}
    <b>Who paid this expense?</b>
    <div className={css.choices}>
      <button type="button" disabled={!priced(row)||fixed} aria-pressed={payer==='broker'} onClick={()=>update({payer:'broker',included:false})}>Broker paid</button>
      <button type="button" disabled={!priced(row)||fixed} aria-pressed={payer==='carrier'} onClick={()=>update({payer:'carrier'})}>We paid</button>
    </div>
    {payer!=='broker'&&<label className={css.check}>
      <input type="checkbox" checked={included} disabled={locked||fixed} onChange={e=>update({included:e.target.checked})}/>
      Already in the freight rate
    </label>}
    {payer&&<small data-tone="green">{payer==='broker'?'Receipt only · +$0.00':included?'Included in rate · +$0.00':
      invoiceCents(row.amount)?'Reimburse · +'+usd(invoiceCents(row.amount)):'Enter the amount paid'}</small>}
  </div>;
}

function SubmissionStatus({client,load,result,onRefresh,recheck}){
  const [decision,choose]=useState(''),[reference,note]=useState('');
  const [busy,working]=useState(false),[problem,warn]=useState('');
  const lock=useRef(false);
  const review=result.status==='review'&&result.owner===true&&result.claim_id;
  const valid=review&&['sent','declined'].includes(decision)&&reference.trim().length>=8;
  async function save(){
    if(lock.current||!valid)return;
    lock.current=true;working(true);warn('');
    try{
      const {data,error}=await client.rpc('rr_company_packet_reconcile',{
        p_load_id:load.id,p_claim_id:result.claim_id,p_sent:decision==='sent',p_reference:reference.trim()
      });
      if(error||data!==true)throw Error();
      recheck();onRefresh();
    }catch{warn('Could not record this result. Refresh and check the invoice.');}
    finally{lock.current=false;working(false);}
  }
  return <div className={css.wrap} data-operator-update-pending={busy||undefined}>
    <FirstLineDelivery state={result.status==='accepted'?'pending':result.status}/>
    {review&&<>
      <strong>NEX-{load.load_number} · {usd(result.total_cents)}</strong>
      <small>Match the recipient, invoice number and amount against the email provider's submission evidence. A missing email in Hotmail Sent Items does not prove a Resend submission failed. Record a later undeliverable notice separately in Billing.</small>
      <select aria-label="Invoice submission result" value={decision} disabled={busy} onChange={e=>choose(e.target.value)}>
        <option value="">On hold</option>
        <option value="sent">Email provider accepted submission</option>
        <option value="declined">Verified no submission occurred</option>
      </select>
      {decision&&<>
        <label>Evidence reference<input aria-label="Evidence reference" disabled={busy} maxLength={500} value={reference}
          placeholder="Message ID or time and subject" onChange={e=>note(e.target.value)}/></label>
        <small>Enter at least 8 characters. Never paste the email body. Saving sends no email.</small>
        <button type="button" className={css.primary} disabled={!valid||busy} onClick={save}>Save submission result</button>
      </>}
      {problem&&<p role="alert">{problem}</p>}
    </>}
    <button type="button" disabled={busy} onClick={()=>{recheck();onRefresh();}}>Refresh invoice</button>
  </div>;
}

export default function InvoiceWizard({client,draft,load,ratecon,documents,onRefresh,onView,onSignRate,signatureBusy}){
  const [chosenStep,go]=useState(null),[amount,setAmount]=useState(null),[confirmed,confirm]=useState(false);
  const [result,status]=useState(null),[problem,error]=useState(''),[preview,view]=useState(null);
  const [adding,setAdding]=useState(false);
  const [search,setSearch]=useState(''),scan=useRef(null);
  useEffect(()=>()=>scan.current?.abort(),[]);
  const heading=useRef(null),picker=useRef(null);
  const [tick,reload]=useState(0);
  const [heldLoad,setHeldLoad]=useState(null);
  useEffect(()=>{
    let live=true;
    returnRpc(client,'rr_product_returns',{p_load_id:load.id}).then(rows=>{
      if(live)setHeldLoad(rows.some(row=>!row.resolved_at)?load.id:null);
    }).catch(()=>{/* Submission is independently guarded by the server. */});
    return ()=>{live=false;};
  },[client,load.id,tick]);
  const rate=useReading(client,canStart(result)?ratecon:null,load,'ratecon');
  const eligible=useMemo(()=>documents.filter(d=>['supporting','expense'].includes(d.kind)||
    (d.kind==='pod'&&draft.deliveries.covered.some(p=>p.document_id===d.id))),[documents,draft]);
  const [items,set]=useState(()=>eligible.filter(attachedReceipt).map(blank));
  // Every invoice requires an explicit choice, including receipts inside a POD.
  const [lumperDecision,setLumperDecision]=useState('');
  const noLumper=lumperDecision==='none';
  const [driverLumper,setDriverLumper]=useState({state:'loading',reports:[],complete:false});
  const [lumperRetry,retryLumper]=useState(0);
  const [rateStatus,setRateStatus]=useState(null);
  useEffect(()=>{
    if(!canStart(result))return;
    let live=true;
    setDriverLumper({state:'loading',reports:[],complete:false});
    Promise.all([readDeliveryLumpers(client,load.id),readLumperRate(client,load.id)]).then(async ([reports,rateState])=>{
      if(!live)return;
      const pref=driverLumperPrefill(reports,eligible,draft.deliveries.total);
      const approvedExtra=await Promise.all((rateState.approval?.other_receipts||[]).map(async receipt=>{
        const doc=eligible.find(d=>d.id===receipt.docId&&d.sha256===receipt.sha256);
        if(!doc)throw Error('Approved receipt changed.');
        const {data,error}=await client.rpc('rr_company_scan_read',{p_document_id:doc.id});
        if(error||!Number.isSafeInteger(data?.revision))throw Error('Could not check approved receipt.');
        return {...blank(doc),payer:'carrier',amount:decimal(receipt.cents),
          read:{source:'approval',cents:receipt.cents,revision:data.revision}};
      }));
      if(!live)return;
      const extra=eligible.filter(attachedReceipt).filter(doc=>doc.id!==rateState.approval?.document_id&&
        !/^Revised-RateCon-/i.test(doc.file_name||'')&&!pref.rows.some(row=>row.doc.id===doc.id)&&!approvedExtra.some(row=>row.doc.id===doc.id));
      set([...pref.rows,...approvedExtra,...extra.map(blank)]);
      setLumperDecision(pref.decision==='none'&&extra.length?'':pref.decision);
      setRateStatus(rateState);
      setDriverLumper({state:'ready',reports,complete:pref.complete});
    }).catch(()=>{if(live)setDriverLumper({state:'error',reports:[],complete:false});});
    return ()=>{live=false;};
  },[client,load.id,result?.status,lumperRetry]);
  useEffect(()=>{
    let live=true;
    packetStatus(client,load.id).then(value=>{if(live)status(value);}).catch(()=>{if(live)status({status:'unknown'});});
    return ()=>{live=false;};
  },[client,load.id,tick]);
  function move(n){
    error('');go(n);
    requestAnimationFrame(()=>heading.current?.scrollIntoView({block:'start'}));
  }
  function updateReceipt(row,changes){
    const apply=rows=>rows.map(r=>r.doc.id===row.doc.id?{...r,...changes}:r);
    set(apply);
    // Stay on step 2 until the user taps Next.
  }
  function chooseLumper(decision){
    if(adding)return;
    setLumperDecision(decision);error('');setSearch('');
    if(decision==='none'){set([]);return;}
    set(rows=>(rows.length?rows:eligible.filter(attachedReceipt).filter(doc=>doc.id!==rateStatus?.approval?.document_id&&!/^Revised-RateCon-/i.test(doc.file_name||'')).map(blank))
      .map(row=>row.reported?row:{...row,payer:decision,included:decision==='broker'?false:row.included}));
  }
  function add(doc){
    error('');
    set(rows=>rows.some(r=>r.doc.id===doc.id)?rows:[...rows,{...blank(doc),payer:lumperDecision}]);
  }
  async function upload(event){
    const files=Array.from(event.currentTarget.files||[]);
    event.currentTarget.value='';
    setAdding(true);error('');
    try{
      const hashes=new Set(items.map(r=>r.doc.sha256));
      for(const file of files){
        const doc=await importReceipt(file,load);
        if(hashes.has(doc.sha256))throw Error('This receipt is already selected.');
        hashes.add(doc.sha256);
        const match=documents.find(d=>d.sha256===doc.sha256);
        if(match&&!eligible.includes(match))throw Error('This file is already on the load. Check its document type first.');
        add(match||doc);
      }
    }catch(e){error(e.message||'Could not import that receipt.');}
    finally{setAdding(false);}
  }
  async function findReceipts(){
    if(adding||scan.current)return;
    const controller=new AbortController(),{signal}=controller;
    scan.current=controller;
    setAdding(true);error('');
    let found=0,unread=0;
    try{
      const {readInvoiceDocument}=await import('./companyInvoiceReader.js');
      for(const [i,doc] of choices.entries()){
        signal.throwIfAborted();
        setSearch('Checking file '+(i+1)+' of '+choices.length+'…');
        try{
          const source=await invoiceSource(client,doc);
          const read=await readInvoiceDocument(source.file,'lumper',{signal,embedded:true});
          signal.throwIfAborted();
          if(!read.cents&&!read.receiptReference){
            if(read.reason!=='Identify the receipt page in the POD.')unread++;
            continue;
          }
          const row={...blank(doc),payer:lumperDecision,amount:decimal(read.cents),reference:read.receiptReference||'',
            read:{...read,revision:source.revision}};
          set(current=>current.some(item=>item.doc.id===doc.id)?current:[...current,row]);
          found++;
        }catch{signal.throwIfAborted();unread++;}
      }
      setSearch((found?'Check each suggested receipt.':'No clear receipt found. Choose a file manually if needed.')+
        (unread?' Check '+unread+' unclear '+(unread===1?'file.':'files.'):''));
    }catch{setSearch(signal.aborted?'Search stopped.':'Choose the receipt manually.');}
    finally{scan.current=null;setAdding(false);}
  }
  const text=amount??decimal(rate?.cents||load.gross_cents);
  const freightCents=invoiceCents(text);
  // A ready draft already has an owner-approved rate. A missing printed
  // total can use that exact amount. Conflicting evidence still needs review.
  const approved=Number(draft.gross_cents)===load.gross_cents&&freightCents===load.gross_cents;
  const manualTotal=rate&&!rate.cents&&rate.reason==='Check the carrier total on the signed rate con.';
  const check=rate&&(!approved||(!manualTotal&&freightCents!==rate.cents));
  const rateReady=rate&&!rate.error&&!rate.loadMismatch&&freightCents&&(!check||confirmed);
  const step=!rate?0:!rateReady?1:chosenStep??1;
  const attachments=items.map(r=>r.doc).filter(d=>d.localFile);
  const choices=eligible.filter(d=>d.id!==rateStatus?.approval?.document_id&&!/^Revised-RateCon-/i.test(d.file_name||'')&&!items.some(r=>r.doc.id===d.id));
  const carrierReported=driverLumper.reports.some(r=>r.payer==='carrier');
  const rateApproval=carrierReported?rateStatus?.approval:null;
  const approvalDoc=rateApproval&&documents.find(d=>d.id===rateApproval.document_id&&d.sha256===rateApproval.sha256&&d.is_ready&&d.is_current);
  const receipts=items.map(r=>({docId:r.doc.id,payer:r.payer,cents:invoiceCents(r.amount),
    treatment:r.payer==='broker'?'records':r.reported==='carrier'&&rateApproval?(rateApproval.mode==='added'?'reimburse':'included'):
      r.included||rate?.lumperIncluded?'included':'reimburse',reference:r.reference||null}));
  const extra=receipts.reduce((sum,r)=>sum+(r.treatment==='reimburse'&&r.payer==='carrier'?r.cents||0:0),0);
  const reportedRowsValid=!carrierReported||driverLumper.reports.filter(r=>r.payer==='carrier').every(r=>receipts.some(x=>
    x.docId===r.document_id&&x.payer==='carrier'&&x.cents===r.amount_cents));
  const valid=driverLumper.state==='ready'&&lumperChoiceReady(lumperDecision,items.length,items.every(reviewed))&&
    (!carrierReported||Boolean(approvalDoc&&reportedRowsValid&&freightCents===load.gross_cents&&freightCents+extra===rateApproval.total_cents));
  const charges={freightCents,receipts,confirmedOverride:confirmed,lumperIncluded:rateApproval?rateApproval.mode==='included':Boolean(rate?.lumperIncluded),
    lumperDecision,revisedRateId:approvalDoc?.id||null};
  const checked=[{doc:ratecon,revision:rate?.revision},...items.map(r=>({doc:r.doc,revision:r.read?.revision})),
    ...(approvalDoc&&approvalDoc.id!==ratecon.id?[{doc:approvalDoc,revision:rateApproval.scan_revision}]:[])];
  if(!result)return <p role="status">Checking previous invoices…</p>;
  if(!canStart(result))return <SubmissionStatus {...{client,load,result,onRefresh}} recheck={()=>{status(null);reload(n=>n+1);}}/>;
  if(heldLoad===load.id)return <p role="status">Invoice on hold. Resolve the product return in Company Control. <button type="button" onClick={()=>reload(n=>n+1)}>Check again</button></p>;
  if(!step)return <p role="status">Checking the signed rate…</p>;
  return <section className={css.wrap} aria-label="Generate invoice" ref={heading} data-operator-update-pending="true">
    <Steps step={step}/>
    {step===1&&result.owner===true&&onSignRate&&<button type="button" className={css.link} disabled={signatureBusy||adding} onClick={onSignRate}>Add Signature to RateCon</button>}
    {step===1&&<>
      <div className={css.row}><h4>Freight rate</h4><button type="button" className={css.link} onClick={e=>onView(e,ratecon,true)}>View rate con ↗</button></div>
      <label>Invoice freight ($)<input className={css.money} inputMode="decimal" disabled={!rate||rate.error||rate.loadMismatch}
        value={rate?text:''} placeholder="Reading rate…" onChange={e=>{go(1);setAmount(e.target.value);confirm(false);}}/></label>
      <Evidence result={rate} amount={load.gross_cents}/>
      {rate?.loadMismatch&&<p role="alert">Load number mismatch. Check the rate confirmation for #{load.load_number}.</p>}
      {check&&!rate.error&&!rate.loadMismatch&&<>
        <small data-tone="amber">Approved load rate · {usd(load.gross_cents)}. Any edit applies to this invoice only.</small>
        <label className={css.check}><input type="checkbox" checked={confirmed} onChange={e=>{go(1);confirm(e.target.checked);}}/>I checked the freight amount against the signed rate con.</label>
      </>}
      {rate?.lumperIncluded&&<small data-tone="amber">Lumper found in rate. Receipts will add $0.00.</small>}
      <div className={css.proofs}>
        <div className={css.row}><b>Signed PODs</b><strong data-tone="green">✓ {draft.deliveries.total}/{draft.deliveries.total}</strong></div>
        {[...draft.deliveries.covered].sort((a,b)=>a.delivery-b.delivery).map(s=>{
          const doc=draft.notifications.find(d=>d.document_id===s.document_id);
          return <button type="button" className={css.proof} key={s.delivery} disabled={!doc} onClick={e=>onView(e,doc)}>
            <span>Delivery {s.delivery}</span><span>View &amp; fix ›</span></button>;
        })}
      </div>
      <button type="button" className={css.primary} disabled={!rateReady} onClick={()=>move(2)}>Next</button>
    </>}
    {step===2&&<>
      <h4>Lumper and other expenses</h4>
      {driverLumper.state==='loading'&&<small role="status">Checking driver delivery reports…</small>}
      {driverLumper.state==='error'&&<div role="alert">Could not verify delivery reports. <button type="button" onClick={()=>retryLumper(n=>n+1)}>Retry</button></div>}
      {driverLumper.state==='ready'&&driverLumper.reports.length>0&&<small data-tone={driverLumper.complete?'green':'amber'}>{driverLumper.complete?'Driver reported all deliveries.':'Some deliveries have no driver report.'} {driverLumper.reports.filter(r=>r.payer==='broker').length} broker paid · {driverLumper.reports.filter(r=>r.payer==='carrier').length} we paid. Check the receipts below.</small>}
      <div className={css.lumperChoices} role="group" aria-label="Lumper payment">
        {[['none','No lumper'],['broker','Broker paid'],['carrier','We paid']].map(([value,label])=>
          <button type="button" key={value} aria-pressed={lumperDecision===value} disabled={adding||driverLumper.state!=='ready'||(carrierReported&&value!=='carrier')} onClick={()=>chooseLumper(value)}>{label}</button>)}
      </div>
      {!lumperDecision&&<small data-tone="amber">Choose one option, including when the receipt is inside the POD.</small>}
      {lumperDecision==='broker'&&<small data-tone="green">Broker paid · $0.00 added. A receipt already inside the signed POD is included automatically. Add a separate receipt only if needed.</small>}
      {lumperDecision==='carrier'&&!items.length&&<small data-tone="amber">Select the receipt from the POD or add the receipt you paid.</small>}
      {rate.lumperIncluded&&!rateApproval&&lumperDecision&&!noLumper&&<small data-tone="amber">Lumper found in rate. Attach for records only.</small>}
      {carrierReported&&<RevisedLumperRate otherReceipts={items.filter(r=>!r.reported&&!r.doc.localFile&&reviewed(r)&&r.payer==='carrier'&&!r.included&&!rate?.lumperIncluded).map(r=>({docId:r.doc.id,sha256:r.doc.sha256,cents:invoiceCents(r.amount)}))} client={client} load={load} status={rateStatus} owner={result.owner===true} approvalDoc={approvalDoc}
        onRefresh={onRefresh} reload={()=>retryLumper(n=>n+1)} onView={async doc=>{try{view((await invoiceSource(client,doc)).file);}catch{error('Could not open revised rate.');}}}/>}
      {lumperDecision&&!noLumper&&items.map(row=><Receipt key={row.doc.id} {...{client,load,row}} locked={rateApproval?rateApproval.mode==='included':rate.lumperIncluded} rateApproval={rateApproval}
        update={changes=>updateReceipt(row,changes)}
        remove={()=>{error('');set(rows=>rows.filter(r=>r.doc.id!==row.doc.id));}}
        open={async doc=>{try{view((await invoiceSource(client,doc)).file);}catch{error('Could not open the receipt.');}}}/>)}
      {lumperDecision&&!noLumper&&<details className={css.more} open={(lumperDecision==='carrier'&&!items.length)||adding||undefined}>
      <summary>{items.length?'+ Add another receipt':'Find or import a receipt'}</summary>
      {choices.length>0&&!scan.current&&<button type="button" className={css.link} disabled={adding} onClick={findReceipts}>Find receipts in PODs &amp; files</button>}
      {search&&<small role="status">{search}</small>}
      {scan.current&&<button type="button" onClick={()=>scan.current?.abort()}>Stop search</button>}
      {choices.length>0&&<select aria-label="Choose receipt on load" value="" disabled={adding} onChange={e=>{const d=choices.find(x=>x.id===e.target.value);if(d)add(d);}}>
        <option value="">+ Choose from load or POD</option>
        {choices.map(d=><option key={d.id} value={d.id}>{d.kind==='pod'?'Inside POD · ':''}{d.file_name}</option>)}
      </select>}
      <input type="file" hidden ref={picker} aria-label="Import receipts" multiple accept="application/pdf,image/jpeg,image/png,image/webp" onChange={upload}/>
      <button type="button" disabled={adding} onClick={()=>picker.current.click()}>{adding&&!scan.current?'Reading…':'+ Import receipt'}</button>
      </details>}
      {carrierReported&&rateApproval&&!valid&&<small data-tone="amber">Check the reported receipts and approved total before continuing.</small>}
      {attachments.length>0&&<small>Imported files are included in this invoice only.</small>}
      {problem&&<div role="alert">{problem} <button type="button" onClick={()=>error('')}>Dismiss</button></div>}
      <div className={css.row}><b>Invoice total</b><strong className={css.total}>{usd(freightCents+extra)}</strong></div>
      <div className={css.buttons}><button type="button" disabled={adding} onClick={()=>move(1)}>Back</button>
        <button type="button" className={css.primary} disabled={!valid||adding||!!problem} onClick={()=>move(3)}>Next</button></div>
      {preview&&<CompanyDocumentViewer previewOnly file={preview} onClose={()=>view(null)}/>}
    </>}
    {step===3&&<InvoicePacket {...{client,draft,load,ratecon,onRefresh,charges,checked}} documents={[...documents,...attachments]}
      owner={result.owner===true} onBack={()=>move(2)}/>}
  </section>;
}
