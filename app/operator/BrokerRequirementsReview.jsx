'use client';
import React,{useEffect,useRef,useState} from 'react';
import {CATEGORIES,brokerScope,validLoadNumber,buildCandidates,prepareReviewPatterns,reviewLookups,applyMemory,applyAiSuggestions,distinctAiRows,normalizeTemplate,requirementSteps,approvedMemory,conflictingPatterns,requirementAssignment,autoAiBatch} from '../../lib/broker-requirements/core.js';
import s from './brokerRequirementsReview.module.css';

async function mailRequest(client,action,payload,signal){
  const {data,error}=await client.auth.getSession(),session=data?.session;
  if(error||!session?.access_token)throw Error('Sign in to Company Control to check Outlook.');
  const response=await fetch('/api/email-import/'+action,{
    method:payload?'POST':'GET',headers:{Authorization:'Bearer '+session.access_token,...(payload?{'Content-Type':'application/json'}:{})},
    ...(payload?{body:JSON.stringify(payload)}:{}),signal,cache:'no-store',redirect:'error'
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(result.error||'Outlook review is unavailable.');
  const current=await client.auth.getSession();
  if(current.data?.session?.user?.id!==session.user.id)throw Error('Account changed. Reopen the load.');
  signal?.throwIfAborted();
  return result;
}
const labels={local:'Recognized on device',learned:'Learned by company',ai:'AI suggestion — verify',manual:'Reviewed manually',unclassified:'Needs review'};
const actorLabel={dispatch:'Dispatch',driver:'Driver',both:'Driver + dispatch'};

export default function BrokerRequirementsReview({client,loadNumber,brokerEmail,onReview,onSave,onSaved}){
  const scope=brokerScope(brokerEmail);
  const [scan,setScan]=useState(null),[refresh,setRefresh]=useState(0),[checking,setChecking]=useState(false);
  const [manual,setManual]=useState(''),[pasted,setPasted]=useState('');
  const [rows,setRows]=useState([]),[organizing,setOrganizing]=useState(false),[memoryOk,setMemoryOk]=useState(false);
  const [overflow,setOverflow]=useState(false),[checked,setChecked]=useState(false);
  const [working,setWorking]=useState(''),[notice,setNotice]=useState(''),[confirmed,setConfirmed]=useState(false);
  const [showAll,setShowAll]=useState(true);
  const [inspected,setInspected]=useState([]);
  const reviewRef=useRef(onReview);reviewRef.current=onReview;
  const active=useRef(null),mounted=useRef(true),lock=useRef(false);
  const attempted=useRef(new Set()),contextRef=useRef('');
  const contextKey=JSON.stringify([scope,loadNumber,rows.map(r=>[r.id,r.key,r.quote,r.category])]);
  contextRef.current=contextKey;
  const unknown=rows.filter(r=>!r.category);
  const aiRows=distinctAiRows(unknown);
  const conflicts=conflictingPatterns(rows);
  const learnedRows=rows.filter(r=>r.origin==='learned').length;
  const dirty=manual.trim()!==pasted;
  const unverified=scan?.unmatchedMessages||[];
  const senderPending=unverified.some(m=>!inspected.includes(m.messageId));
  const uncertain=!scan||Boolean(scan.error)||scan.incomplete||scan.unmatchedSenders>0||!scan.sources?.length||overflow;
  function invalidate(){
    setChecked(false);setConfirmed(false);reviewRef.current?.(null);
  }
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;active.current?.abort();};},[]);
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal;
    invalidate();setScan(null);setInspected([]);setChecking(true);setNotice('');
    async function check(){
      try{
        if(!validLoadNumber(loadNumber)||!scope)throw Error('Enter the correct load number and broker email, or review the broker emails manually.');
        const office=await client.rpc('rr_company_broker_watch_status').abortSignal(signal);
        let result;
        if(!office.error&&office.data?.enabled&&office.data?.owner){
          const read=await client.functions.invoke('rr-broker-watch',{body:{action:'requirements',loadNumber,brokerEmail},timeout:55000});
          signal.throwIfAborted();
          if(read.error||!read.data)throw Error('Office broker mailbox unavailable. Check Outlook or paste the email below.');
          result=read.data;
        }else{
          const status=await mailRequest(client,'status',null,signal);
          if(!status.connected||!status.connectionId)throw Error('Enable Broker Watch in Company Inbox, connect Outlook in Smart Reader, or paste the broker email below.');
          result=await mailRequest(client,'requirements',{connectionId:status.connectionId,loadNumber,brokerEmail},signal);
        }
        if(!Array.isArray(result.sources))throw Error('Outlook returned an incomplete result.');
        setScan(result);
      }catch(e){if(!signal.aborted)setScan({sources:[],incomplete:true,error:e.message||'Could not check Outlook.'});}
      finally{if(!signal.aborted)setChecking(false);}
    }
    void check();
    return()=>controller.abort();
  },[client,loadNumber,brokerEmail,scope,refresh]);
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal;
    invalidate();setOrganizing(true);setMemoryOk(false);setRows([]);
    const sources=[...(scan?.sources||[]),...(pasted?[{body:pasted,subject:'Email pasted and reviewed by dispatch'}]:[])];
    const result=buildCandidates(sources);setOverflow(result.incomplete);
    async function organize(){
      let next=result.rows;
      try{
        if(scope&&next.length){
          next=await prepareReviewPatterns(next,scope);
          signal.throwIfAborted();
          const memory=Object.create(null);
          for(const keys of reviewLookups(next)){
            const {data,error}=await client.rpc('rr_company_broker_requirement_lookup',{p_keys:keys}).abortSignal(signal);
            signal.throwIfAborted();
            if(error||!data||typeof data!=='object'||Array.isArray(data))throw Error('Memory unavailable');
            Object.assign(memory,data);
          }
          next=applyMemory(next,memory);setMemoryOk(true);
        }
      }catch{if(signal.aborted)return;setMemoryOk(false);}
      if(!signal.aborted){setRows(next);setOrganizing(false);}
    }
    void organize();
    return()=>controller.abort();
  },[client,scope,scan,pasted]);
  function selectCategory(id,category){
    invalidate();
    setRows(old=>old.map(row=>row.id===id?{...row,category,origin:'manual'}:row));
  }
  async function assist(batch=aiRows){
    if(lock.current||!memoryOk||!batch.length||checking||organizing||dirty||confirmed)return;
    const startedContext=contextRef.current;
    lock.current=true;invalidate();setNotice('');setWorking('AI review');
    const controller=new AbortController();active.current=controller;
    try{
      const result=await mailRequest(client,'requirements-ai',{clauses:batch.map(r=>({id:r.id,text:normalizeTemplate(r.quote)}))},controller.signal);
      if(mounted.current&&!controller.signal.aborted&&contextRef.current===startedContext){setRows(previous=>applyAiSuggestions(previous,result.suggestions));setNotice('AI proposed categories only. Verify each against the current email before saving.');}
    }catch(e){if(mounted.current&&!controller.signal.aborted)setNotice(e.message||'AI unavailable. Review manually.');}
    finally{lock.current=false;if(mounted.current)setWorking('');}
  }
  // Local classification and reviewed memory run first. One bounded automatic
  // AI attempt per distinct source batch; rerenders and repeated email scans
  // cannot cause the same batch to be billed again in this review session.
  useEffect(()=>{
    if(checking||organizing||working||dirty||confirmed||!memoryOk||lock.current)return;
    const batch=autoAiBatch(rows);
    if(!batch.length)return;
    const key=JSON.stringify([scope,loadNumber,batch.map(r=>[r.key,r.quote])]);
    if(attempted.current.has(key))return;
    // Avoid cascading paid batches or retries after provider/quota errors.
    const sourceKey=JSON.stringify([scope,loadNumber,(scan?.sources||[]).map(s=>s.messageId),pasted]);
    if(attempted.current.has(sourceKey))return;
    attempted.current.add(sourceKey);attempted.current.add(key);
    void assist(batch);
  },[rows,memoryOk,checking,organizing,working,dirty,confirmed,scope,loadNumber,scan,pasted]);
  async function confirm(){
    if(lock.current||!checked||unknown.length||checking||organizing||dirty||senderPending||confirmed)return;
    lock.current=true;setNotice('');setWorking('Saving review');
    const controller=new AbortController();active.current=controller;
    try{
      const steps=requirementSteps(rows);
      steps.push({title:'Broker email review',detail:'Dispatch reviewed broker email instructions and compared them with the current rate confirmation.',
        brokerRequirementReview:{version:1,reviewedAt:new Date().toISOString(),matchedEmails:scan?.sources?.length||0,messageIds:[...new Set([...(scan?.sources||[]).map(s=>s.messageId),...inspected])].filter(id=>typeof id==='string'&&id.length<=2048),manualCheck:uncertain||Boolean(pasted)}});
      const patterns=approvedMemory(rows,{confirmed:checked,brokerEmail,loadNumber});
      // A rejected or stale edit must not teach rules to other loads.
      if(onSave)await onSave(steps);
      controller.signal.throwIfAborted();
      let learned=0,notSaved=false;
      if(Object.keys(patterns).length){
        if(!memoryOk)notSaved=true;
        else try{
          const {data,error}=await client.rpc('rr_company_broker_requirement_learn',{p_patterns:patterns}).abortSignal(controller.signal);
          if(error||data!==true)notSaved=true;
          else learned=Object.keys(patterns).length;
        }catch{notSaved=true;}
      }
      if(!mounted.current||controller.signal.aborted)return;
      onSaved?.({learned,notSaved});
      reviewRef.current?.({number:loadNumber,email:brokerEmail,steps});
      setConfirmed(true);setNotice(notSaved?'Review ready. The current instructions are preserved. Company memory could not be saved.':learned?'Review complete. '+learned+' approved pattern(s) saved for future loads.':'Review complete. No new patterns saved.');
    }catch(e){if(mounted.current&&!controller.signal.aborted)setNotice(e.message||'Could not save the review.');}
    finally{lock.current=false;if(mounted.current)setWorking('');}
  }
  const disabled=checking||organizing||Boolean(working);
  return <section className={s.review} aria-label="Broker email requirements">
    <header><strong>Broker email requirements</strong><small>Local reader first · company memory second · AI automatically assists with unfamiliar actionable clauses; you verify before saving.</small></header>
    {checking?<p role="status">Checking the current broker emails…</p>:<div className={s.actions}>
      <span>{scan?.sources?.length||0} matched broker emails</span>
      <button type="button" disabled={disabled} onClick={()=>setRefresh(x=>x+1)}>Refresh email</button>
    </div>}
    {scan?.error&&<p role="alert" className={s.warning}>{scan.error}</p>}
    {!checking&&uncertain&&<p className={s.warning}>Coverage is not complete. Check Outlook for messages without this load number, other broker contacts, and attachments. Include any missing instructions below.</p>}
    <details>
      <summary>Paste an additional broker email</summary>
      <textarea aria-label="Broker email text" value={manual} maxLength={24000} disabled={disabled} rows={4}
        onChange={e=>{setManual(e.target.value);invalidate();}}/>
      <button type="button" disabled={disabled||!dirty} onClick={()=>{setPasted(manual.trim());}}>Include pasted email</button>
    </details>
    {(scan?.sources||[]).length>0&&<details><summary>Original matched email text</summary>
      {scan.sources.map(source=><article key={source.messageId} className={s.source}>
        <strong>{source.subject}</strong><small>{source.sender} · {source.receivedAt}</small>
        {source.webLink&&<a href={source.webLink} target="_blank" rel="noreferrer noopener">Open original email</a>}
        <pre>{source.body}</pre>
      </article>)}
    </details>}
    {unverified.length>0&&<details open>
      <summary>Other senders · verify these emails ({unverified.length})</summary>
      <p>Read these in Outlook. Paste any genuine broker instructions above. The app will not learn requirements from an unverified sender automatically.</p>
      {unverified.map(m=><article className={s.source} key={m.messageId}>
        <strong>{m.subject}</strong><small>{m.sender} · {m.receivedAt}</small>
        {m.webLink&&<a href={m.webLink} target="_blank" rel="noreferrer noopener">Open original email</a>}
        <label className={s.confirm}><input type="checkbox" disabled={disabled||confirmed} checked={inspected.includes(m.messageId)}
          onChange={e=>{invalidate();setInspected(old=>e.target.checked?[...old,m.messageId]:old.filter(id=>id!==m.messageId));}}/>
          <span>I inspected this email and included any valid instructions.</span></label>
      </article>)}
    </details>}
    {organizing&&<p role="status">Matching existing company rules…</p>}
    {!organizing&&rows.length>0&&<>
      <div className={s.actions}><strong>{rows.length} clauses · {unknown.length} need classification</strong>
        <button type="button" disabled={disabled||!memoryOk||!aiRows.length||dirty} onClick={()=>assist()}>AI check new ({aiRows.length})</button>
      </div>
      {!memoryOk&&<small>Company memory is unavailable. Local and manual review still work; paid AI is disabled.</small>}
      {learnedRows>0&&<small>{learnedRows} matched a reviewed broker rule. Check the current values before saving.</small>}
      {conflicts.size>0&&<p className={s.warning} role="status">Similar instructions have different categories. These choices apply to this load only.</p>}
      {pasted&&<small>Pasted instructions apply only to this load. Future rules come from matched broker emails.</small>}
      <button type="button" onClick={()=>setShowAll(v=>!v)}>{showAll?'Show only unclassified':'Show all recognized and new clauses'}</button>
      {(showAll?rows:unknown).map(row=><article className={s.clause} key={row.id}>
        <small>{labels[row.origin]||'Needs review'}{row.category&&CATEGORIES[row.category]?' · '+actorLabel[requirementAssignment(row.category).actor]:''}</small>
        <p>{row.quote}</p><small>{row.source.subject}</small>
        {conflicts.has(row.key)&&<small>Different categories · current load only</small>}
        <label>Requirement<select value={row.category} disabled={disabled} onChange={e=>selectCategory(row.id,e.target.value)}>
          <option value="">Choose category</option>{Object.entries(CATEGORIES).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          <option value="ignore">Informational only — do not add to load</option>
        </select></label>
      </article>)}
      <p>Current values come from the original email. Pickup references, appointments and temperatures must be checked in the load fields; conflicting values are never overwritten automatically.</p>
    </>}
    {dirty&&<p className={s.warning}>Include or remove the pasted text before confirming.</p>}
    <label className={s.confirm}><input type="checkbox" checked={checked} disabled={disabled||dirty||confirmed} onChange={e=>{setChecked(e.target.checked);reviewRef.current?.(null);}}/>
      <span>{uncertain?'I manually checked the complete broker email thread and attachments, compared the rate confirmation, and reviewed all instructions above.':'I reviewed the matched emails, checked the full thread and attachments, and compared all requirements with the current rate confirmation.'}</span>
    </label>
    <button type="button" className={s.primary} disabled={disabled||!checked||unknown.length>0||dirty||senderPending||confirmed} onClick={confirm}>
      {working|| (confirmed?'Requirements reviewed':onSave?'Review and save to load':'Confirm broker requirements')}
    </button>
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
