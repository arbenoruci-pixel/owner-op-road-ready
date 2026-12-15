'use client';
import React,{useEffect,useRef,useState} from 'react';
import d from './nartaDashboard.module.css';
const rateReasons={
 rate_mail_invalid_pdf:'The file did not pass PDF checks.',
 rate_mail_incomplete:'The download was incomplete.',
 rate_mail_changed:'Outlook returned different copies of the attachment.',
 rate_mail_size:'The attachment exceeded the download limit.',
 rate_preflight_size:'The file requires manual review.',
 graph_throttled:'Outlook temporarily limited requests.',
 rate_mail_unavailable:'Outlook could not return the attachment.',
 invalid_mail_identity:'The original attachment could not be identified.',
 intake_unavailable:'The attachment check could not finish.'
};
const labels={confirmed_exact:'Current acknowledgment verified · exact authenticated reply',historical_ack:'Previous acknowledgment · retained as history',already_recorded:'Acknowledgment already recorded',exact_review:'Exact reply · owner review',source_review:'Invoice matched · original reply needs review',no_unique_current_submission:'No unique current invoice match',queued:'Waiting for original email check',review_format:'Unverified format · review',read_failed:'Read failed · check Outlook'};
async function intakeStatus(client){
 const next=await client.rpc('rr_company_intake_learning_status');
 if(next.error||!Array.isArray(next.data?.receipts))throw Error('Learned intake status unavailable.');
 return next.data;
}
function Receipts({rows,openLoad}){
 return rows.map((x,i)=><article className={d.task} key={JSON.stringify([x.invoiceNumber,x.receivedAt,i])}>
  <strong>{x.invoiceNumber}{x.loadNumber?' · #'+x.loadNumber:''}</strong>
  <small>{labels[x.status]||'Review'}</small>
  {Number.isFinite(Date.parse(x.receivedAt))&&<small>Received {new Date(x.receivedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
  {x.beforeAuto===true&&<p className={d.warning}>This reply arrived before automatic verification was enabled. Compare it with the original submission before resending. Payment requires separate proof.</p>}
  {x.webLink&&<a className={d.textButton} href={x.webLink} target="_blank" rel="noopener noreferrer">Open original FirstLine email</a>}
  {x.loadId&&typeof openLoad==='function'&&<button type="button" className={d.button} onClick={()=>openLoad({loadId:x.loadId,operatorId:x.operatorId})}>Review current invoice</button>}
 </article>);
}
// Read the existing owner snapshot only on request. Never pair another
// operator's reply or an older invoice revision with a pending case.
export function FirstLineReplyCheck({client,item}){
 const [open,setOpen]=useState(false),[result,setResult]=useState(null);
 const {load_id,operator_id,source_key}=item;
 useEffect(()=>{
  if(!open)return;
  let active=true;
  intakeStatus(client).then(data=>{
   if(active)setResult({client,partial:Boolean(data.error),rows:data.receipts.filter(x=>
    x?.loadId===load_id&&x.operatorId===operator_id&&x.sourceKey===source_key)});
  }).catch(()=>{if(active)setResult({client,failed:true});});
  return()=>{active=false;};
 },[open,client,load_id,operator_id,source_key]);
 return <>
  <button type="button" className={d.button} aria-expanded={open} onClick={()=>{setResult(null);setOpen(!open);}}>{open?'Hide FirstLine replies':'Check FirstLine replies'}</button>
  {open&&(result?.client!==client?<small role="status">Checking FirstLine replies…</small>
   :result.failed?<small role="alert">Could not check replies. Review Outlook before resending.</small>
   :<>
    {result.partial&&<small className={d.warning}>The mailbox scan is incomplete. Review Outlook before resending.</small>}
    {result.rows.length?<Receipts rows={result.rows}/>:!result.partial&&<small>No matching reply in the latest 30 results. Check Outlook before resending.</small>}
   </>)}
 </>;
}
export default function NartaIntakeLearning({client,openLoad}){
 const [open,setOpen]=useState(false),[data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const lock=useRef(false),alive=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 async function refresh(){
  const next=await intakeStatus(client);
  if(alive.current)setData(next);
 }
 async function check(){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');
  try{await refresh();}catch(e){if(alive.current)setError(e.message);}finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 useEffect(()=>{if(open)void check();},[open,client]);
 async function setAuto(value){
  if(lock.current||!data)return;
  if(value&&!window.confirm('Allow automatic FirstLine acknowledgment only for new, authenticated replies linked to the exact current invoice and original message? This never marks Paid.'))return;
  lock.current=true;setBusy(true);setError('');
  try{const x=await client.rpc('rr_company_firstline_set_auto',{p_enabled:value});if(x.error||x.data!==true)throw Error('Authorization not confirmed.');await refresh();}
  catch(e){if(alive.current)setError(e.message);}finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 return <details className={d.fold} onToggle={e=>setOpen(e.currentTarget.open)}><summary><span>Learned intake · RateCon &amp; FirstLine</span><small>{data?.autoConfirmExact?'Exact receipt auto':'Review'}</small></summary>
 {open&&<section className={d.panel}>
  {error&&<p role="alert" className={d.warning}>{error}</p>}
  {data&&<>
   <strong>RateCon preflight</strong>
   <div className={d.metrics}>
    <div><span>Ready for Smart Reader</span><strong>{data.ratePreflight?.readyForReader??'—'}</strong></div>
    <div><span>Exact duplicate already filed</span><strong>{data.ratePreflight?.duplicateFiled??'—'}</strong></div>
    <div><span>Ambiguous association</span><strong>{data.ratePreflight?.ambiguous??'—'}</strong></div>
    <div><span>Large PDFs · manual</span><strong>{data.ratePreflight?.largeManual??'—'}</strong></div>
    <div><span>Failed · needs review</span><strong>{data.ratePreflight?.failed??'—'}</strong></div>
    <div><span>Waiting for retry</span><strong>{data.ratePreflight?.retrying??'—'}</strong></div>
   </div>
   {(data.ratePreflight?.failed>0||data.ratePreflight?.retrying>0)&&<>
    {!data.enabled?<p className={d.warning}>Broker Watch is off. Automatic retries are paused. Check the original Outlook attachments.</p>:<>
     {data.ratePreflight.retrying>0&&<small>Broker Watch will retry queued files automatically.</small>}
     {data.ratePreflight.failed>0&&<p className={d.warning}>For failed files, open Incoming Rate Cons and choose Review &amp; auto-fill. If the file still fails or is missing, check the original PDF in Outlook.</p>}
    </>}
    {Array.isArray(data.ratePreflight.issues)&&data.ratePreflight.issues.map(x=><article className={d.task} key={x.id}>
     <strong>{x.name}</strong>
     <small>{x.issue==='retrying'?'Waiting for retry':'Needs review'} · {rateReasons[x.errorCode]||'Earlier check failed without a recorded reason.'}</small>
    </article>)}
    {data.ratePreflight.failed+data.ratePreflight.retrying>10&&<small>Showing ten files, with failed checks first.</small>}
   </>}
   <small>Exact-byte deduplication uses current company originals. New/revised PDFs stay in the Smart Reader review; driver assignment is confirmed by dispatch.</small>
   <strong>FirstLine acknowledgment</strong>
   <small>Last factor check: {data.lastChecked?new Date(data.lastChecked).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT':'Not yet verified'}</small>
   {data.error&&<p className={d.warning}>Factor mailbox scan incomplete. Check the original Outlook messages.</p>}
   <label className={d.toggle}><input type="checkbox" checked={Boolean(data.autoConfirmExact)} disabled={busy||(!data.enabled&&!data.autoConfirmExact)} onChange={e=>setAuto(e.target.checked)}/><span>Automatically record exact authenticated FirstLine replies</span></label>
   <small>New receipts only. The exact current invoice, load, original reply parent and mail authentication must match. Unlinked provider references stay in review. No automatic Paid, resend or financial adjustment.</small>
   <Receipts rows={data.receipts} openLoad={openLoad}/>
  </>}
  <button type="button" className={d.button} disabled={busy} onClick={check}>{busy?'Checking…':'Refresh learned intake'}</button>
 </section>}</details>;
}
