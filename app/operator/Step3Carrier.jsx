'use client';
import ArrivalContactField from './ArrivalContactField.jsx';
import CompanyRateImport from './CompanyRateImport.jsx';
import React,{useState,useRef} from 'react';
import TeamAccess from './TeamAccess.jsx';
import CompanyInbox from './CompanyInbox.jsx';
import CompanyOriginalLink from './CompanyOriginalLink.jsx';
import DriverNotices from './DriverNotices.jsx';
import DriverPay from './DriverPay.jsx';
import CompanyFreightWeek from './CompanyFreightWeek.jsx';
import CarrierPodInvoiceInbox from './PodInvoiceDrafts.jsx';
import {usePortalClient} from './PortalSession.jsx';
import {allRows,rows} from './portalData.js';
import {currentWeek,weekStart} from './financials.js';
import {isTestLoad} from './loadIdentity.js';
import {parseUSDCents,settlementDisplay} from '../../lib/rr-lease/intake-contract.js';
import {api,rpc,useRead,ReadState,Action,OriginalLink,CompanyNumbers,money,docFields} from './Step3Workspace.jsx';
import css from './step3.module.css';
import office from './officeTools.module.css';
import {reviewedDriverSteps,submitTonu} from './step3Actions.js';
const val=(f,k)=>String(f.get(k)||'').trim();
const flags=f=>Object.fromEntries(['detention','layover','lumper'].map(k=>[k,f.has(k)]));
const reasonField=<label>Review reason / evidence reference<textarea name="reason" required maxLength={1000}/></label>;
function Submit({label,run,done,children}){const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');const lock=useRef(false);
 return <form className={css.form} onSubmit={async e=>{e.preventDefault();if(lock.current)return;const f=new FormData(e.currentTarget);lock.current=true;setBusy(true);setError('');setMessage('');try{await run(f);setMessage('Saved');done?.()}catch(e){setError(e.message||'Review required')}finally{lock.current=false;setBusy(false)}}}>{children}<button className={css.primary} type="submit" disabled={busy}>{busy?'Working…':label}</button>{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</form>
}
// Mount on the first expansion so a closed list never starts a request per
// record. Keep opened forms mounted when collapsed to preserve work in progress.
function Disclosure({className,summary,focusKey,children}){
 const ref=useRef(null),initial=useRef(Boolean(focusKey));
 const [visited,setVisited]=useState(Boolean(focusKey));
 React.useEffect(()=>{
   if(focusKey&&ref.current){setVisited(true);ref.current.open=true;}
 },[focusKey]);
 return <details className={className} ref={ref} open={initial.current||undefined}
   onToggle={e=>{if(e.target===e.currentTarget&&e.currentTarget.open)setVisited(true);}}>
   <summary>{summary}</summary>{(visited||focusKey)&&children}
 </details>;
}
function Panel({title,subtitle,children,focused}){
 return <Disclosure className={css.panel} focusKey={focused}
   summary={<span><strong>{title}</strong>{subtitle&&<small>{subtitle}</small>}</span>}>
   <div className={css.detail}>{children}</div>
 </Disclosure>;
}
function OfficeGroup({title,description,focusKey,children}){
 return <Disclosure className={office.group} focusKey={focusKey}
   summary={<span><strong>{title}</strong><small>{description}</small></span>}>
   <div className={office.body}>{children}</div>
 </Disclosure>;
}
function OperatorSelect({operators,name='operatorId',onChange}){
 return <label>Operator<select name={name} required defaultValue="" onChange={onChange}>
   <option value="" disabled>Select verified operator</option>
   {operators.map(o=><option value={o.id} key={o.id}>{o.company_name} · {o.driver_name}</option>)}
 </select></label>;
}
function LoadSelect({loads,required=false,name='loadId',disabled=false,fromUpload=false}){
 return <label>Matched load<select name={name} required={required} disabled={disabled} defaultValue="">
   <option value="">{disabled?'Select an operator first':required?'Select exact load':fromUpload?'Use original upload’s load':'No existing load'}</option>
   {loads.map(l=><option key={l.id} value={l.id}>{l.broker_name} · {l.load_number} ({l.status})</option>)}
 </select></label>;
}
function SettlementSelect({settlements,disabled}){
 return <label>Draft settlement<select name="settlementId" required disabled={disabled} defaultValue="">
   <option value="">{disabled?'Select an operator first':settlements.length?'Select exact settlement':'No draft settlement for this operator'}</option>
   {settlements.map(s=><option key={s.id} value={s.id}>{s.driver_name} · {s.week_start}</option>)}
 </select></label>;
}
function Accessorials(){return <div className={css.stack}><p>Mark all accessorial clauses present in the original:</p>{['detention','layover','lumper'].map(k=><label className={css.checkbox} key={k}><input name={k} type="checkbox"/>{k}</label>)}</div>}
function ArchivePreview({item}){const c=usePortalClient(),[blob,setBlob]=useState(null);React.useEffect(()=>()=>{if(blob)URL.revokeObjectURL(blob.url)},[blob]);return blob?<div className={css.stack}><a href={blob.url} download={blob.name}>Save original</a>{blob.type==='application/pdf'&&<a href={blob.url} target="_blank" rel="noreferrer">View PDF</a>}{blob.type.startsWith('image/')&&<img style={{maxWidth:'100%'}} src={blob.url} alt={blob.name}/>}<button type="button" onClick={()=>setBlob(null)}>Close original</button></div>:<Action run={async()=>{const p=await rpc(c,'rr_lease_step3_intake_original',{p_source_ref:item.source_ref,p_attachment_ref:item.attachment_ref});const b=Uint8Array.from(atob(p.bytes),x=>x.charCodeAt(0));const h=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');if(h!==p.sha256)throw Error('Archive checksum mismatch');const mime=['application/pdf','image/jpeg','image/png','image/webp'].includes(p.mime)?p.mime:'application/octet-stream';setBlob({url:URL.createObjectURL(new Blob([b],{type:mime})),name:p.name,type:mime})}}>Inspect archived original</Action>}
const documentKinds=['ratecon','pod','bol','supporting','fuel','expense'];
function IntakeAssignment({item,operators,loads,settlements,done}){
 const c=usePortalClient();
 const [kind,setKind]=useState(documentKinds.includes(item.proposal?.kind)?item.proposal.kind:'supporting');
 const [operatorId,setOperatorId]=useState('');
 const expense=kind==='fuel'||kind==='expense';
 const candidates=expense?operators.filter(o=>o.workspace_kind==='leased'):operators;
 const fromUpload=kind==='pod'&&item.source_ref?.startsWith('driver_upload:');
 const needsLoad=kind!=='ratecon'&&!fromUpload;
 const matches=operatorId?loads.filter(l=>l.operator_id===operatorId&&!['closed','cancelled'].includes(l.status)):[];
 const drafts=operatorId?settlements.filter(s=>s.operator_id===operatorId&&s.status==='draft'):[];
 function assign(f){
   if(!operatorId||val(f,'operatorId')!==operatorId||!candidates.some(o=>o.id===operatorId))
     throw Error('Choose an operator from this company.');
   const loadId=val(f,'loadId')||null,settlementId=val(f,'settlementId');
   if(expense){
     if(loadId||!drafts.some(s=>s.id===settlementId))throw Error('Choose a draft settlement for this operator.');
   }else if(settlementId||(loadId?!matches.some(l=>l.id===loadId):needsLoad)){
     throw Error('Choose a load for this operator.');
   }
   return api(c,'intake/assign',{sourceRef:item.source_ref,attachmentRef:item.attachment_ref,operatorId,loadId,
     kind,reason:val(f,'reason'),execute:true,
     ...(kind==='ratecon'?{accessorials:flags(f),...(!loadId?{broker:val(f,'broker'),loadNumber:val(f,'loadNumber')}:{})}:{}),
     ...(expense?{settlementId,amountCents:parseUSDCents(val(f,'amount')),paidBy:val(f,'paidBy'),transactionRef:val(f,'transactionRef')}:{})});
 }
 return <Panel title={item.file_name||'Unidentified original'} subtitle={item.reason}>
   <p>Proposal: {item.proposal?.kind||'unknown'} · {money(item.proposal?.amountCents)} · DRAFT</p>
   {item.original_archived&&<ArchivePreview item={item}/>}
   <Submit label="File original as DRAFT" done={done} run={assign}>
     <label>Document type<select value={kind} onChange={e=>{setKind(e.target.value);setOperatorId('');}}>
       {documentKinds.map(k=><option key={k}>{k}</option>)}</select></label>
     <OperatorSelect key={kind} operators={candidates} onChange={e=>setOperatorId(e.target.value)}/>
     {!expense&&<LoadSelect key={kind+operatorId} loads={matches} required={needsLoad} fromUpload={fromUpload} disabled={!operatorId}/>}
     {kind==='ratecon'&&<><p>For a new load, leave the load selector blank and confirm broker + number.</p>
       <label>Broker (new load)<input name="broker" maxLength={200}/></label>
       <label>Load number (new load)<input name="loadNumber" maxLength={120}/></label><Accessorials/></>}
     {expense&&<><SettlementSelect key={kind+operatorId} settlements={drafts} disabled={!operatorId}/>
       <label>Exact amount USD<input name="amount" inputMode="decimal" required/></label>
       {kind==='fuel'?<label>Who paid for fuel?
         <select key={'fuel-'+operatorId} name="paidBy" required defaultValue="">
           <option value="" disabled>Choose who paid</option>
           <option value="carrier">Company paid · deduct from driver pay</option>
           <option value="operator">Driver paid · $0 deducted</option>
         </select>
       </label>:<label>Paid by<select name="paidBy"><option value="carrier">Carrier</option><option value="operator">Operator</option></select></label>}
       <label>Provider transaction reference<input name="transactionRef" required placeholder={kind==='fuel'?'mudflap:transaction-id':'expense:transaction-id'}/></label></>}
     {reasonField}
   </Submit>
 </Panel>;
}
function RateReview({r,done}){const c=usePortalClient();
 const [shipper,setShipper]=useState(''),[receiver,setReceiver]=useState('');
 return <Panel title={r.broker_name+' · '+r.load_number} subtitle="Rate confirmation · independent review">
 <CompanyOriginalLink id={r.id} label="Inspect original rate confirmation"/>
 <Submit label="Verify rate and activate load" done={done} run={f=>{const fields={gross_cents:parseUSDCents(val(f,'gross')),pickup_address:val(f,'pickup'),delivery_address:val(f,'delivery'),pickup_number:val(f,'pu')||null,delivery_number:val(f,'del')||null,pickup_at:val(f,'pickupAt')||null,delivery_at:val(f,'deliveryAt')||null,pickup_timezone:val(f,'pickupTz')||null,delivery_timezone:val(f,'deliveryTz')||null,steps:reviewedDriverSteps(f),accessorials:flags(f),broker_rules:Object.fromEntries(['tracking','detention','layover','lumper','podDeadline'].map(k=>[k,val(f,'rule_'+k)]).filter(([,v])=>v))};return rpc(c,'rr_lease_step3_verify_ratecon',{p_document_id:r.id,p_fields:fields,p_previous_ratecon_id:r.previous_ratecon_id||null,p_reason:val(f,'reason')})}}>
 <label>Invoice gross USD<input required name="gross" inputMode="decimal"/></label><label>Pickup address<textarea name="pickup" required onChange={()=>setShipper('')}/></label><label>Delivery address<textarea name="delivery" required onChange={()=>setReceiver('')}/></label><div className={css.grid}><label>PU #<input name="pu"/></label><label>DEL #<input name="del"/></label></div>
 <p>Appointments: include actual ISO timestamp with explicit offset and IANA timezone; leave blank if unknown.</p><label>Pickup timestamp<input name="pickupAt" placeholder="2026-11-30T08:00:00-06:00"/></label><label>Pickup timezone<input name="pickupTz" placeholder="America/Chicago"/></label><label>Delivery timestamp<input name="deliveryAt"/></label><label>Delivery timezone<input name="deliveryTz"/></label><label>Reviewed dispatch steps<textarea name="steps" required maxLength={2000}/></label>
 <details><summary>Broker contact and special requirements</summary><div className={css.stack}>
 <p>Copy the broker contact and instructions from the verified load paperwork.</p>
 <label>Broker email<input type="email" name="brokerEmail" maxLength={254}/></label>
 <label>Broker phone<input type="tel" name="brokerPhone" maxLength={50}/></label>
 <ArrivalContactField kind="pickup" name="pickupArrivalNotifyEmail" value={shipper} onChange={setShipper}/>
 <ArrivalContactField kind="delivery" name="deliveryArrivalNotifyEmail" value={receiver} onChange={setReceiver}/>
 <label>Instructions for every pickup<textarea name="pickupInstructions" maxLength={2000}/></label>
 <label>Instructions for every delivery<textarea name="deliveryInstructions" maxLength={2000}/></label>
 <fieldset><legend>When to notify the broker about a delay</legend>
 <p>Enter minutes from check-in only if the rate confirmation gives a notice deadline. Leave blank if it only lists free time or a payment rate.</p>
 <div className={css.grid}>
 <label>Pickup notice (minutes)<input type="number" inputMode="numeric" min="0" max="1440" step="1" name="pickupDetentionNoticeMinutes"/></label>
 <label>Delivery notice (minutes)<input type="number" inputMode="numeric" min="0" max="1440" step="1" name="deliveryDetentionNoticeMinutes"/></label>
 </div></fieldset>
 </div></details><Accessorials/>{['tracking','detention','layover','lumper','podDeadline'].map(k=><label key={k}>{k} terms<textarea name={'rule_'+k}/></label>)}{reasonField}</Submit></Panel>}
function PhonePodDecision({p,done}) {
 const c=usePortalClient();
 return <Submit label="Record POD decision" done={done} run={f=>api(c,'pod/review',{documentId:p.document_id,approve:val(f,'decision')==='approve',setAsFinalPod:f.has('final'),reason:val(f,'reason')})}><label>Decision<select name="decision"><option value="approve">Approve</option><option value="reject">Reject</option></select></label><label className={css.checkbox}><input name="final" type="checkbox"/>This is the final POD (not an intermediate stop)</label>{reasonField}</Submit>;
}
function PhoneReview({p,done}){return <Panel title={p.broker_name+' · '+p.load_number} subtitle="Phone POD awaiting review"><CompanyOriginalLink id={p.document_id}/><PhonePodDecision p={p} done={done}/></Panel>}
function AttachmentReview({d,done}){const c=usePortalClient();return <Panel title={d.broker_name+' · '+d.load_number} subtitle={d.kind+' · archived original'}><CompanyOriginalLink id={d.id}/><Submit label="Verify original" done={done} run={f=>rpc(c,'rr_lease_step3_verify_attachment',{p_document_id:d.id,p_set_as_final:f.has('final'),p_reason:val(f,'reason')})}>{d.kind==='pod'&&<label className={css.checkbox}><input name="final" type="checkbox"/>Final delivery POD</label>}{reasonField}</Submit></Panel>}
function ExpenseReview({a,done}){const c=usePortalClient();return <Panel title={a.description} subtitle={money(a.amount_cents)+' · '+a.paid_by+' · DRAFT'}><OriginalLink wallet id={a.wallet_document_id} operatorId={a.operator_id}/><Submit label="Approve exact receipt · POSTED" done={done} run={f=>rpc(c,'rr_lease_step3_approve_expense',{p_adjustment_id:a.id,p_reason:val(f,'reason')})}>{reasonField}</Submit></Panel>}
function AmazonReview({a,operators,done}){const c=usePortalClient();return <Panel title={a.amazon_trip_id||a.amazon_block_id||a.amazon_load_id} subtitle={a.report_status+' · '+money(a.amount_cents)+' · '+(a.event_date||'Unknown date')}><p>Confirm exact dispatch assignment using independent evidence. Email signals cannot become payable.</p>{['COMPLETED','PAID','TONU'].includes(a.report_status)?<Submit label="Verify and assign Amazon DIRECT" done={done} run={f=>rpc(c,'rr_lease_step3_assign_amazon',{p_row_id:a.id,p_operator_id:val(f,'operatorId'),p_reason:val(f,'reason')})}><OperatorSelect operators={operators}/>{reasonField}</Submit>:<p>Awaiting official report.</p>}</Panel>}
function FirstLineReview({e,loads,proofs,done}){const c=usePortalClient(),[proof,setProof]=useState('');const selected=proofs.find(p=>p.archive_id===proof);
 return <Panel title={e.event_type+' · '+(e.invoice_reference||'Unknown invoice')} subtitle={money(e.amount_cents)+' · '+e.review_status}><p>Reference: {e.external_reference}</p>{e.reverses_external_reference&&<p>Reverses {e.reverses_external_reference}</p>}
 {e.review_status==='PENDING_PROOF'&&!e.load_id?<Submit label="Match exact FirstLine invoice" done={done} run={f=>rpc(c,'rr_lease_step3_match_firstline',{p_event_id:e.id,p_load_id:val(f,'loadId'),p_reason:val(f,'reason')})}><LoadSelect loads={loads.filter(l=>l.billing_channel==='FIRSTLINE_FACTORED')} required/>{reasonField}</Submit>:e.review_status==='PENDING_PROOF'?<Submit label="Record private proof decision" done={done} run={f=>rpc(c,'rr_lease_step3_review_firstline',{p_event_id:e.id,p_status:val(f,'status'),p_proof_archive_id:proof,p_reason:val(f,'reason')})}><label>Independent proof<select required value={proof} onChange={x=>setProof(x.target.value)}><option value="">Select archived evidence</option>{proofs.map(p=><option key={p.archive_id+':'+p.attachment_ref} value={p.archive_id}>{p.file_name}</option>)}</select></label>{selected&&<ArchivePreview key={selected.archive_id} item={selected}/>}<label>Decision<select name="status"><option value="VERIFIED">Verified</option><option value="CANCELLED_BY_FACTOR">Cancelled by factor</option></select></label>{reasonField}<p>Private decision only. Does not create driver deduction.</p></Submit>:null}</Panel>}
const categories=['FREIGHT','FSC','DETENTION','LAYOVER','TONU','LUMPER_REIMBURSEMENT'];
function ComponentReview({l,done}){
 return <Panel title={l.broker_name+' · '+l.load_number} subtitle={'ITEMIZED · invoice '+money(l.gross_cents)}><p>Enter each verified component and select its matching source. The database must reconcile every cent. Do not add a blank or guessed item.</p>
   <ComponentForm l={l} done={done}/>
 </Panel>;
}
function ComponentForm({l,done}){
 const c=usePortalClient(),docs=useRead(()=>rows(c.from('rr_lease_documents').select(docFields).eq('load_id',l.id).eq('is_current',true).eq('is_ready',true).in('kind',['ratecon','supporting']).order('id')),[c,l.id]);
 return <><ReadState state={docs}>{ds=><><div className={css.stack}>{ds.map(d=><CompanyOriginalLink key={d.id} id={d.id} label={d.file_name}/>)}</div><Submit label="Post verified itemized batch" done={done} run={f=>rpc(c,'rr_lease_step3_post_components',{p_load_id:l.id,p_items:categories.filter(k=>val(f,k)!=='').map(k=>({type:k,amountCents:parseUSDCents(val(f,k)),documentId:val(f,'doc_'+k),paidBy:k==='LUMPER_REIMBURSEMENT'?val(f,'payer'):'operator'})),p_reason:val(f,'reason')})}>{categories.map(k=><div className={css.grid} key={k}><label>{k} USD<input name={k} inputMode="decimal"/></label><label>Original proof<select name={'doc_'+k}><option value="">Select original</option>{ds.map(d=><option key={d.id} value={d.id}>{d.file_name}</option>)}</select></label></div>)}<label>Lumper payer<select name="payer"><option value="operator">Driver paid</option><option value="carrier">Carrier advanced</option></select></label>{reasonField}</Submit></>}</ReadState></>;
}
export function TonuApprovalForm({load,documents,done}){
 const c=usePortalClient();
 return <Submit label="Approve confirmed OTR TONU · POSTED" done={done} run={f=>submitTonu(c,load.id,f)}>
 <p>Cancellation compensation only. Frozen carrier fee applies automatically; no POD or delivery is required. Confirm that this load was cancelled and never delivered.</p>
 <label>Original cancellation document<select name="documentId" required defaultValue=""><option value="" disabled>Select filed supporting original</option>{documents.map(d=><option key={d.id} value={d.id}>{d.file_name}</option>)}</select></label>
 <label>Confirmed TONU amount (USD)<input name="amount" inputMode="decimal" required/></label>
 <label>Actual cancellation timestamp with offset<input name="cancelledAt" required placeholder="2026-11-26T10:00:00-06:00"/></label>
 <label className={css.checkbox}><input type="checkbox" name="confirmCancellation" required/>I checked the original cancellation confirmation and amount.</label>{reasonField}
 </Submit>;
}
function TonuReview({l,done,refresh}){
 return <Panel title={l.broker_name+' · '+l.load_number} subtitle="OTR cancellation / TONU">
   <TonuForm l={l} done={done} refresh={refresh}/>
 </Panel>;
}
function TonuForm({l,done,refresh}){
 const c=usePortalClient(),docs=useRead(()=>rows(c.from('rr_lease_documents').select(docFields).eq('load_id',l.id).eq('is_ready',true).eq('kind','supporting').order('id')),[c,l.id,refresh]);
 return <><ReadState state={docs}>{ds=>ds.length?<><p>Inspect the independent cancellation original first.</p>{ds.map(d=><CompanyOriginalLink key={d.id} id={d.id} label={d.file_name}/>)}<TonuApprovalForm load={l} documents={ds} done={done}/></>:<p>File the cancellation attachment as a supporting document through Intake first.</p>}</ReadState></>;
}

function Finalize({l,done}){const c=usePortalClient();return <Panel title={l.broker_name+' · '+l.load_number} subtitle="Confirm actual delivery"><CompanyOriginalLink id={l.final_pod_id}/><Submit label="Finalize all stops and allocate settlement" done={done} run={f=>{if(!f.has('complete'))throw Error('Confirm every required stop');return rpc(c,'rr_lease_step3_finalize',{p_load_id:l.id,p_delivery_date:val(f,'date'),p_reason:val(f,'reason')})}}><label>Actual delivery date<input type="date" name="date" required/></label><label className={css.checkbox}><input type="checkbox" name="complete" required/>All required stops completed</label>{reasonField}</Submit></Panel>}
function SettlementControl({s,done,refresh,focused}){
 return <Panel title={s.driver_name+' · '+s.week_start} subtitle="Draft weekly statement" focused={focused}>
   <SettlementForm s={s} done={done} refresh={refresh}/>
 </Panel>;
}
function SettlementForm({s,done,refresh}){
 const c=usePortalClient(),state=useRead(()=>rows(c.from('rr_lease_settlement_totals').select('*').eq('settlement_id',s.id)),[c,s.id,refresh]);
 return <><ReadState state={state}>{rs=>{if(!rs[0])return <p>Totals unavailable</p>;try{const t=settlementDisplay(rs[0]);return <div className={css.stack}><p>Estimated {money(t.estimatedNetCents)} · verified {money(t.verifiedNetCents)}</p><p>Confirmed payable: {t.isConfirmed?money(t.netCents):'Pending'}</p></div>}catch{return <p role="alert">Reconciliation required</p>}}}</ReadState>
 {['insurance','fuel','eld'].map(k=><div key={k} className={css.panel}><div className={css.detail}><h3>{k.toUpperCase()}</h3>{k!=='fuel'&&<Submit label={'Apply authorized weekly '+k} done={done} run={f=>rpc(c,'rr_lease_step3_apply_weekly_cost',{p_settlement_id:s.id,p_kind:k,p_reason:val(f,'reason')})}>{reasonField}</Submit>}<Submit label={'Save '+k+' review'} done={done} run={f=>rpc(c,'rr_lease_step3_cost_review',{p_settlement_id:s.id,p_kind:k,p_outcome:val(f,'outcome'),p_reason:val(f,'reason')})}><label>Outcome<select name="outcome"><option value="complete">Complete</option><option value="none">Confirmed none</option><option value="deferred">Documented defer</option></select></label>{reasonField}</Submit></div></div>)}
 <Submit label="Issue settlement · LOCKED snapshot" done={done} run={f=>{if(!f.has('confirm'))throw Error('Confirm issue');return rpc(c,'rr_lease_step3_issue',{p_settlement_id:s.id,p_reason:val(f,'reason')})}}><label className={css.checkbox}><input name="confirm" type="checkbox" required/>I reviewed the statement and understand issuance is immutable.</label>{reasonField}</Submit></>;
}
function ReportUpload({kind,done,workspaceId}){const c=usePortalClient(),[file,setFile]=useState(null),[result,setResult]=useState(null);return <Panel title={kind==='amazon'?'Import Amazon Relay CSV/XLSX':'Import FirstLine CSV'}><label>Original report<input type="file" accept={kind==='amazon'?'.csv,.xlsx':'.csv'} onChange={e=>setFile(e.target.files?.[0]||null)}/></label><Action run={async()=>{if(!file)throw Error('Select original report');const ext=file.name.toLowerCase().split('.').at(-1);if(ext!=='csv'&&(ext!=='xlsx'||kind!=='amazon'))throw Error('Unsupported format');const result=await api(c,'imports/'+kind,file,{...(workspaceId?{'X-Company-Workspace':workspaceId}:{}),'Content-Type':ext==='csv'?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});setResult(result);done?.()}}>Archive and import for review</Action>{result&&<p>Original archived · {JSON.stringify(result.results||{})} · no automatic payout</p>}</Panel>}
const loadColumns='id,operator_id,broker_name,load_number,status,billing_channel,ledger_mode,final_pod_id,gross_cents,settlement_id,actual_delivery_date,load_type,broker_rules,cancelled_at';
function queueSummary(states,describe){
 if(states.some(s=>s.error))return 'Some records unavailable · Open to review';
 if(states.some(s=>s.value===null))return 'Checking records…';
 return describe();
}

function FirstLineEvents({events,loads,refresh,done}){
 const c=usePortalClient();
 const needsProof=events.some(e=>e.review_status==='PENDING_PROOF'&&e.load_id);
 const proofs=useRead(()=>needsProof?rpc(c,'rr_lease_step3_firstline_proofs'):[],[c,needsProof,refresh]);
 return <>
   {proofs.error&&<p role="alert">FirstLine proof unavailable. Refresh before verifying payments.</p>}
   {events.map(e=><FirstLineReview key={e.id} e={e} loads={loads} proofs={proofs.value||[]} done={done}/>)}
 </>;
}

function OfficeTools({operators,ownerId,viewerId=ownerId,refresh,done,podLoadId,onClearPodLoad,openNotice,onNoticeOpened,openInvoices}){
 const [historyDriver,setHistoryDriver]=useState('');
 const leased=operators.filter(o=>o.workspace_kind==='leased');
 const selected=leased.find(o=>o.id===historyDriver);
 const c=usePortalClient(),[week,setWeek]=useState(()=>currentWeek());
 const ids=operators.map(o=>o.id),scope=ids.join(',');
 const carrier=operators.find(o=>o.workspace_kind==='carrier');
 // A delayed report or proof lookup must not hide the other office queues.
 const inbox=useRead(()=>api(c,'intake/review'),[c,refresh,scope]);
 const reports=useRead(()=>api(c,'imports/review'),[c,refresh,scope]);
 const work=useRead(()=>rpc(c,'rr_lease_step3_worklist'),[c,refresh,scope]);
 const history=useRead(()=>ids.length?allRows(()=>c.from('rr_lease_loads').select(loadColumns)
   .in('operator_id',ids).order('updated_at',{ascending:false}).order('id',{ascending:false})):[],[c,refresh,scope]);
 const scoped=(history.value||[]).filter(l=>ids.includes(l.operator_id));
 const tests=new Set(scoped.filter(isTestLoad).map(l=>l.id));
 const production=item=>!isTestLoad(item)&&!tests.has(item.load_id);
 const loads=scoped.filter(l=>!isTestLoad(l));
 const finals=loads.filter(l=>l.final_pod_id&&!l.actual_delivery_date&&['assigned','picked_up','delivered'].includes(l.status));
 const itemized=loads.filter(l=>l.ledger_mode==='ITEMIZED'&&l.settlement_id&&l.gross_cents!=null);
 const cancellations=loads.filter(l=>l.billing_channel==='FIRSTLINE_FACTORED'&&l.load_type==='FREIGHT'
   &&['assigned','picked_up'].includes(l.status)&&!l.settlement_id&&!l.final_pod_id&&!l.actual_delivery_date&&l.gross_cents!=null);
 const {intake:allIntake=[],pods:allPods=[],amazon=[]}=inbox.value||{};
 const {rates:allRates=[],attachments:allAttachments=[],expenses=[],settlements=[]}=work.value||{};
 const intake=allIntake.filter(production),pods=allPods.filter(production);
 const rates=allRates.filter(production),attachments=allAttachments.filter(production);
 const {conflicts=[],firstline=[]}=reports.value||{};
 const pending=firstline.filter(e=>e.review_status==='PENDING_PROOF').length;
 return <div className={office.groups}>
   {[inbox,reports,work,history].some(s=>s.error)&&<button type="button" onClick={done}>Retry office checks</button>}
   <OfficeGroup title="Invoices & PODs" focusKey={podLoadId||openInvoices}
     description={queueSummary([inbox,history],()=>pods.length+' phone PODs · '+finals.length+' deliveries to confirm')}>
     <CarrierPodInvoiceInbox key={podLoadId || 'all'} refresh={refresh} done={done} loadId={podLoadId} onClear={onClearPodLoad}/>
     <ReadState state={inbox}>{()=>pods.length>0&&<>
       <h3>Phone PODs ({pods.length})</h3>
       {pods.map(p=><PhoneReview key={p.document_id} p={p} done={done}/>)}
     </>}</ReadState>
     <ReadState state={history}>{()=>finals.length>0&&<>
       <h3>Confirm delivery ({finals.length})</h3>
       {finals.map(l=><Finalize key={l.id} l={l} done={done}/>)}
     </>}</ReadState>
   </OfficeGroup>
   <OfficeGroup title="Documents & dispatch"
     description={queueSummary([inbox,work],()=>intake.length+' in intake · '+rates.length+' rates · '+attachments.length+' attachments')}>
     <CompanyRateImport key={ownerId} client={c} operators={operators} ownerId={ownerId} done={done}
       rateMailEnabled={Boolean(ownerId&&viewerId===ownerId)}/>
     <ReadState state={inbox}>{()=><>
       <h3>Intake ({intake.length})</h3>
       {intake.length>0&&<ReadState state={history}>{()=>intake.map(i=>
         <IntakeAssignment key={i.source_ref+':'+i.attachment_ref} item={i} operators={operators}
           loads={loads} settlements={settlements} done={done}/>)}</ReadState>}
     </>}</ReadState>
     <ReadState state={work}>{()=><>
       <h3>Rate confirmations ({rates.length})</h3>
       {rates.map(r=><RateReview key={r.id} r={r} done={done}/>)}
       <h3>Supporting documents ({attachments.length})</h3>
       {attachments.map(d=><AttachmentReview key={d.id} d={d} done={done}/>)}
     </>}</ReadState>
   </OfficeGroup>
   <OfficeGroup title="Driver settlements & expenses"
     description={queueSummary([work,history],()=>settlements.length+' drafts to review · '+expenses.length+' expenses · '+itemized.length+' itemized loads')}>
     {leased.length>0&&<label>Settlement history
       <select value={historyDriver} onChange={e=>setHistoryDriver(e.target.value)}>
         <option value="">Choose a driver for statements &amp; PDFs</option>
         {leased.map(o=><option key={o.id} value={o.id}>{o.driver_name} · {o.company_name}</option>)}
       </select>
     </label>}
     {selected&&<CompanyFreightWeek operator={selected} viewerId={viewerId}>
       <DriverPay key={selected.id} operator={selected} viewerId={viewerId} refresh={refresh} driverPreview company/>
     </CompanyFreightWeek>}
     <ReadState state={work}>{()=><>
       <h3>Weekly settlement controls ({settlements.length})</h3>
       {settlements.map(s=><SettlementControl key={s.id} s={s} done={done} refresh={refresh}/>)}
       <h3>Expense receipts ({expenses.length})</h3>
       {expenses.map(a=><ExpenseReview key={a.id} a={a} done={done}/>)}
     </>}</ReadState>
     <ReadState state={history}>{()=><>
       <h3>Itemized loads ({itemized.length})</h3>
       {itemized.map(l=><ComponentReview key={l.id} l={l} done={done}/>)}
     </>}</ReadState>
   </OfficeGroup>
   <OfficeGroup title="Reports & payments"
     description={queueSummary([inbox,reports],()=>pending+' FirstLine reviews · '+amazon.length+' Amazon rows · '+conflicts.length+' conflicts')}>
     <h3>Company summary</h3>
     <label>Summary week starting Monday<input type="date" value={week}
       onChange={e=>{if(e.target.value)setWeek(weekStart(e.target.value))}}/></label>
     <CompanyNumbers week={week} refresh={refresh}/>
     <h3>Import reports</h3>
     <ReportUpload workspaceId={carrier?.id} kind="amazon" done={done}/>
     <ReportUpload workspaceId={carrier?.id} kind="firstline" done={done}/>
     <ReadState state={inbox}>{()=><>
       <h3>Amazon unassigned ({amazon.length})</h3>
       {amazon.map(a=><AmazonReview key={a.id} a={a} operators={operators} done={done}/>)}
     </>}</ReadState>
     <ReadState state={reports}>{()=><>
       <h3>Report conflicts ({conflicts.length})</h3>
       {conflicts.map(x=><article className={css.panel} key={x.archive_id+':'+x.canonical_key}>
         <div className={css.detail}><strong>{x.kind} · {x.canonical_key}</strong><p>{x.reason}</p>
           <small>Held for evidence review. No automatic allocation.</small></div>
       </article>)}
       <h3>FirstLine private events ({firstline.length})</h3>
       {firstline.length>0&&<ReadState state={history}>{()=>
         <FirstLineEvents events={firstline} loads={loads} refresh={refresh} done={done}/>}</ReadState>}
     </>}</ReadState>
   </OfficeGroup>
   <OfficeGroup title="Other actions" description="Driver notices · Cancellations and TONU" focusKey={openNotice?.noticeId||openNotice?.operatorId}>
     {operators.filter(o=>o.workspace_kind==='carrier').map(o=>
       <DriverNotices key={o.id} operatorId={o.id} publish openNotice={openNotice?.operatorId===o.id ? openNotice : null} onNoticeOpened={onNoticeOpened}/>)}
     <ReadState state={history}>{()=><>
       <h3>Cancellation compensation</h3>
       <p>Open a load here only if it was cancelled before delivery and the broker confirmed TONU.</p>
       {cancellations.map(l=><TonuReview key={l.id} l={l} done={done} refresh={refresh}/>)}
       {!cancellations.length&&<p>No eligible loads.</p>}
     </>}</ReadState>
   </OfficeGroup>
 </div>;
}

function SettlementReview({target,refresh,done,operator,viewerId}){
 const client=usePortalClient();
 const state=useRead(()=>rpc(client,'rr_lease_step3_worklist'),[client,refresh,target.settlementId]);
 return <section aria-label="Settlement review" className={css.stack}>
   <h2>Settlement review</h2>
   <ReadState state={state}>{work=>{
     const draft=work.settlements?.find(s=>s.id===target.settlementId&&s.operator_id===target.operatorId&&
       s.status==='draft'&&s.week_start===target.weekStart);
     return draft?<CompanyFreightWeek operator={operator} viewerId={viewerId} initialWeek={draft.week_start}><SettlementControl s={draft} focused done={done} refresh={refresh}/></CompanyFreightWeek>:<p role="status">This draft is no longer available for review.</p>;
   }}</ReadState>
 </section>;
}
export default function CarrierControl(props){
 const [office,setOffice]=useState(Boolean(props.podLoadId||props.openNotice));
 React.useEffect(()=>{if(props.podLoadId||props.openNotice)setOffice(true);},[props.podLoadId,props.openNotice]);
 const team=props.canManageTeam&&<TeamAccess ownerId={props.ownerId} canIssueActivationCodes={props.canIssueActivationCodes}/>;
 const showOffice=()=>{setOffice(true);window.scrollTo(0,0);};
 const showInvoices=()=>{setOffice('invoices');window.scrollTo(0,0);};
 const showInbox=()=>{props.onClearPodLoad?.();setOffice(false);window.scrollTo(0,0);};
 return <>
   <h2 className={css.screenReaderOnly}>Company control · private</h2>
   {office?<div className={css.stack}>
     <div className={css.bar}><button type="button" onClick={showInbox}>‹ Drivers &amp; loads</button><h3>Office tools</h3></div>
     {props.tools}{team}<OfficeTools key={props.operators.map(o=>o.id).join(',')} {...props} openInvoices={office==='invoices'}/>
   </div>:<CompanyInbox key={JSON.stringify([props.ownerId,...props.operators.map(o=>o.id)])} {...props} team={team} openOffice={showOffice}
     renderSettlement={target=><SettlementReview target={target} operator={props.operators.find(o=>o.id===target.operatorId)} viewerId={props.viewerId||props.ownerId} refresh={props.refresh} done={props.done}/>}
     renderInvoice={(id,operatorId)=><CarrierPodInvoiceInbox key={id} loadId={id} operatorId={operatorId} refresh={props.refresh} done={props.done} onClear={showInvoices}/>}/>}
 </>;
}
