'use client';
import LoadReview,{useLoadReview} from './LoadReview.jsx';
import {createInboxQueue,retryInboxRead} from './inboxRead.js';
import {useInboxRead} from './useInboxRead.js';
import {confirmOfficeBol} from './manualPickup.js';
import {attentionDecisions,attentionGroups,attentionStatus,partitionMailHolds} from './inboxAttention.js';
import {DispatchWarnings} from './StopSyncAlerts.jsx';
import ReturnHolds from './ReturnHolds.jsx';
import {isRetiredTestLoad} from './loadIdentity.js';
import CompanyIssueHelp from './CompanyIssueHelp.jsx';
import CompanyRateImport from './CompanyRateImport.jsx';
import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {money} from './Step3Workspace.jsx';
import {appointment} from './portalData.js';
import {readCompanyToday,companyToday,readBolRateAlerts} from './companyToday.js';
import {companyDecisions} from './companyDecisions.js';
import {AttentionActions,AttentionHistory,useAttention} from './CompanyAttention.jsx';
import CompanyInvoiceOverview from './CompanyInvoiceOverview.jsx';
import CompanyPayOverview,{driverPaySummary,useCompanyPayOverview} from './CompanyPayOverview.jsx';
import {deliveredGrossCents} from './companyPayOverview.js';
import {payWeek} from './payPresentation.js';
import control from './companyControl.module.css';
import {billingLabel} from './companyBilling.js';
import CompanyDirectory,{LoadDates} from './CompanyDirectory.jsx';
import CompanyEmails from './CompanyEmails.jsx';
import NartaAIControl from './NartaAIControl.jsx';
import BrokerWatch from './BrokerWatch.jsx';
import s from './companyInbox.module.css';

const paths={
  today:<><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4m8-4v4M3 10h18M7 15h4"/></>,
  drivers:<><path d="M3 17V5h11v12H9m5-9h4l3.5 5v4H20m-4 0h-2"/><circle cx="6" cy="17" r="2.4"/><circle cx="18" cy="17" r="2.4"/></>,
  invoices:<path d="M5 2h10l4 4v16l-3.5-2-3.5 2-3.5-2L5 22zM9 8h4m-4 4h6m-6 4h4"/>,
  pay:<><path d="M20 8V4H5a2 2 0 0 0 0 4h16v12H5a2 2 0 0 1-2-2V6"/><path d="M21 12h-5a2 2 0 0 0 0 4h5"/></>,
  search:<><circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 4.5 4.5"/></>,
  arrow:<path d="m9 5 7 7-7 7"/>,
  refresh:<><path d="M20 11a8 8 0 1 0-2.3 6.6M20 5v6h-6"/></>,
  clock:<><circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l4 2"/></>,
  file:<><path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4"/></>,
  warning:<><path d="m10.4 4-8 14a1.6 1.6 0 0 0 1.4 2.4h16.4a1.6 1.6 0 0 0 1.4-2.4l-8-14a1.85 1.85 0 0 0-3.2 0Z"/><path d="M12 9v4m0 3.5v.1"/></>,
  tools:<><path d="M3 7h7m4 0h7M3 17h11m4 0h3"/><circle cx="12" cy="7" r="2.2"/><circle cx="16" cy="17" r="2.2"/></>,
  mail:<><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 7 9-7"/></>,
};
function Icon({name,size=18}){
  return <svg width={size} height={size} aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">{paths[name]}</svg>;
}
export function InboxRefresh({onRefresh}){
  return <button type="button" title="Refresh inbox" aria-label="Refresh inbox" className={s.refresh} onClick={onRefresh}><Icon name="refresh" size={20}/></button>;
}
const compact=value=>String(value??'').trim().toLowerCase();
const matches=(query,...values)=>values.some(v=>compact(v).includes(query));
const matchLoad=(l,q)=>matches(q,l.load_number,'#'+l.load_number,l.broker_name,l.pickup_address,l.delivery_address,
  l.billing?.invoice_number,l.invoice_number,billingLabel(l.billing));
const timeZone='America/Chicago';
const dateLabel=new Intl.DateTimeFormat('en-US',{timeZone,weekday:'short',month:'short',day:'numeric'});
const pages={today:'Today',drivers:'Drivers',invoices:'Invoices',pay:'Driver pay'};
function inboxDate(value,now){
  const date=new Date(value);
  if(!value||!Number.isFinite(date.getTime()))return '';
  const day=t=>new Intl.DateTimeFormat('en-US',{timeZone,month:'short',day:'numeric',year:'numeric'}).format(t);
  return new Intl.DateTimeFormat('en-US',day(date)===day(now)?
    {timeZone,hour:'numeric',minute:'2-digit'}:{timeZone,month:'short',day:'numeric'}).format(date);
}
function useBrokerMailHolds(client,owner,refresh,minute,afterChange,queue){
  const [revision,reload]=useState(0),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [confirmed,setConfirmed]=useState([]);
  const lock=useRef(false);
  const check=useInboxRead(queue,signal=>queue(async()=>{
    const {data,error}=await retryInboxRead(()=>(client.networkClient||client).rpc('rr_company_broker_mail_holds'),{signal,attempts:1});
    if(error)throw error;
    if(!Array.isArray(data))throw Error('Could not check held broker emails.');
    return {owner,rows:data};
  },signal),[client,owner,refresh,minute,revision],{enabled:!!owner});
  const current=owner&&check.value?.owner===owner?check.value:null;
  // A failed refresh may still carry the pre-confirmation list. Suppress only
  // the exact job whose manual acknowledgement succeeded on the server.
  const rows=(current?.rows||[]).filter(row=>!confirmed.some(c=>c.owner===owner&&c.jobId===row.jobId&&
    c.loadId===row.loadId&&c.event===row.event&&c.createdAt===row.createdAt));
  function acknowledged(row){
    setConfirmed(old=>[...old,{owner,jobId:row.jobId,loadId:row.loadId,event:row.event,createdAt:row.createdAt}]);
    reload(n=>n+1);afterChange();
  }
  async function handled(row,id){
    if(lock.current||!window.confirm('Confirm you handled '+row.label+' for #'+row.loadNumber+' manually. This clears the alert without sending an email.'))return;
    lock.current=true;setBusy(id);setError('');
    try{
      const {data,error}=await (client.networkClient||client).rpc('rr_company_broker_hold_done',{p_job_id:row.jobId,p_event:row.event});
      if(error||data!==true)throw Error();
      acknowledged(row);
    }catch{setError('Could not confirm manual follow-up. Refresh and try again.');}
    finally{lock.current=false;setBusy('');}
  }
  async function sentBol(row,id){
    if(lock.current)return;
    lock.current=true;setBusy(id);setError('');
    try{
      if(await confirmOfficeBol(client,row,message=>window.confirm(message))){
        acknowledged(row);
      }
    }catch{setError('Refresh the pickup and check the BOL and broker before confirming. Do not resend.');}
    finally{lock.current=false;setBusy('');}
  }
  return {rows,handled,sentBol,busy,pending:!!owner&&!current&&!check.error,
    error:owner&&(error||(check.error?'Held broker emails may be out of date.':'')),
    retry:()=>{setError('');reload(n=>n+1);}};
}
function HoldControls({rows,mail}){
  return rows.map(row=>{
    const id='broker-hold:'+row.jobId+':'+row.event;
    return <div className={s.issueButtons} key={id}>
      {row.event==='pickup_documents'&&<button type="button" disabled={!!mail.busy} onClick={()=>mail.sentBol(row,id+'-bol')}>
        {mail.busy===id+'-bol'?'Checking…':'I sent the BOL'}</button>}
      <button type="button" disabled={!!mail.busy} onClick={()=>mail.handled(row,id)}>
        {mail.busy===id?'Saving…':row.event==='pickup_documents'?'Dismiss alert only':row.label+' · Mark handled manually'}</button>
    </div>;
  });
}
function Driver({d,load,onOpen,expanded,pay,grossDelivered}){
  const active=Boolean(load&&load.id===d.active?.id);
  const initials=d.name.trim().split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]).join('').toUpperCase();
  const stop=active&&d.nextStop;
  const upcoming=stop&&(stop.schedule||appointment(stop.at,stop.zone));
  const miles=active&&d.mileage;
  const coverage=active&&d.coverage;
  const description=load&&!active?d.tripStates[load.id]?.label:d.status;
  const location=stop?.place||stop?.address||load?.delivery_address;
  const gross=load?.gross_cents!=null?money(load.gross_cents):null;
  const officeTime=stop?.zone&&stop.zone!==timeZone&&/(Z|[+-]\d\d:?\d\d)$/i.test(stop.at)?appointment(stop.at,timeZone):'';
  const next=expanded&&d.next&&(!load||active)&&d.next.id!==load?.id?d.next:null;
  const detail=[miles?.miles&&(miles.cityEstimate?'Est. ':'')+miles.miles.toLocaleString('en-US')+(miles.basis==='loaded'?' loaded mi':' mi'),
    miles?.rate&&miles.rate+'/mi',coverage?.bol===true?'BOL ✓':null,coverage?.total&&coverage.files?'POD '+coverage.verified+'/'+coverage.total+' verified':null].filter(Boolean);
  return <button type="button" data-testid="today-driver" className={s.driver} data-active={active||undefined} onClick={onOpen}>
    <span className={s.dot} aria-hidden="true"/><span className={s.avatar} aria-hidden="true">{initials}</span>
    <span className={s.lines}>
      <span className={s.name}><b>{d.name}</b><Icon name="arrow" size={14}/></span>
      {load?<span className={s.subject}><span>Load #{load.load_number} · {load.broker_name}</span>{gross&&<strong>{gross}</strong>}</span>:<span className={s.subject}>{d.operator.company_name}</span>}
      <span className={s.preview}><span>{[description,location].filter(Boolean).join(' · ')}</span>
        {active&&<span className={s.active}>Active</span>}
      </span>
      {!upcoming&&load&&<LoadDates load={load} trip={d.tripStates[load.id]} route={d.routeEndpoints[load.id]}/>}
      {upcoming&&<span className={s.appointment}>{stop.kind==='pickup'?'Pickup':'Delivery'} {stop.number} · {upcoming}</span>}
      {officeTime&&<span className={s.meta}>Chicago · {officeTime}</span>}
      {detail.length>0&&<span className={s.meta}>{detail.join(' · ')}</span>}
      {next&&<span className={s.appointment}>Next pickup · #{next.load_number} · {appointment(next.pickup_at,next.pickup_timezone)||next.pickup_address||'Time pending'}</span>}
      {expanded&&grossDelivered!=null&&<span className={s.meta}>Delivered this week · {money(grossDelivered)} gross</span>}
      {expanded&&grossDelivered==null&&pay?.grossCents!=null&&<span className={s.meta}>This week’s settlement · {money(pay.grossCents)} fee-eligible gross</span>}
      {expanded&&pay?.latest&&<span className={s.meta}>Latest paid week · {payWeek(pay.latest.weekStart)} · {money(pay.latest.amountCents)}</span>}
    </span>
  </button>;
}
function ResolveBol({item,onResolve}){
  const [state,setState]=useState('');
  async function resolve(){
    if(state==='saving')return;
    setState('saving');
    try{await onResolve(item);setState('resolved');}
    catch{setState('error');}
  }
  return <span style={{display:'block',padding:'8px 14px'}}>
    <button type="button" className={s.back} disabled={state==='saving'||state==='resolved'} onClick={resolve}>
      {state==='saving'?'Saving…':state==='resolved'?'Resolved':'✓ Resolve'}
    </button>
    {state==='error'&&<span role="alert"> Could not resolve. Refresh and try again.</span>}
  </span>;
}

function Issue({item,open,control}){
  const icon=item.kind==='appointment'?'clock':item.kind==='settlement'?'pay':
    ['broker-email','firstline-receipt','broker-holds'].includes(item.kind)?'mail':item.tone==='urgent'?'warning':'file';
  return <div data-return={item.id}>
    <button type="button" className={s.issue} data-testid="today-issue" data-tone={item.tone} onClick={open}>
    <span className={s.symbol}><Icon name={icon}/></span>
    <span className={s.lines}><span className={s.headline}><b>{item.title}</b><span>{item.loadNumber?'#'+item.loadNumber:item.driverName}</span></span>
      <span className={s.description}>{[item.loadNumber&&item.driverName,item.summary||item.detail,item.receivedAt&&inboxDate(item.receivedAt,Date.now())].filter(Boolean).join(' · ')}</span>
      {item.action&&<span className={s.issueAction}>{[item.owner,item.action].filter(Boolean).join(' · ')}</span>}
      {item.lastConfirmedAt&&<small>Last confirmed · {appointment(item.lastConfirmedAt,item.zone)}</small>}
    </span><Icon name="arrow" size={15}/>
    </button>
    {item.kind==='bol-rate'&&<ResolveBol item={item} onResolve={control.resolveBol}/>}
    {item.kind==='broker-holds'?<HoldControls rows={item.holds} mail={control.mail}/>:
      <AttentionActions key={item.memoIds?.[0]} item={item} control={control}/>}
  </div>;
}

export default function CompanyInbox({operators,ownerId,viewerId=ownerId,onSelectOperator,refresh,done,embedded,openOffice,renderInvoice,renderSettlement,tools,team,dispatchSnapshot}){
  const client=usePortalClient();
  const [clock,setClock]=useState(()=>Date.now()),[retry,setRetry]=useState(0);
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[expanded,setExpanded]=useState(false);
  const [target,setTarget]=useState(null),[emailsOpen,setEmailsOpen]=useState(false);
  const [page,setPage]=useState('today'),[invoiceFilter,setInvoiceFilter]=useState('all');
  const [brokerActions,setBrokerActions]=useState();
  const [officeDispatch,setOfficeDispatch]=useState(null);
  const anchor=useRef(null),returnTo=useRef(null),lastTime=useRef(Date.now());
  const scope=JSON.stringify(operators.map(o=>[o.id,o.driver_name,o.company_name]));
  const api=client.networkClient||client;
  const queue=useMemo(()=>createInboxQueue(),[api,scope,ownerId,viewerId]);
  const visible=!target&&!emailsOpen;
  const snapshot=useInboxRead(queue,async signal=>{
    lastTime.current=Date.now();
    const value=await readCompanyToday(api,operators,{queue,signal});
    const time=Date.now();
    return {value,time};
  },[api,scope,refresh,retry],{enabled:visible});
  const now=Math.max(clock,snapshot.value?.time||0);
  // Reflect confirmed edits while navigating within one driver's inbox.
  // A new server snapshot supersedes the local edits on refresh or re-entry.
  const [edits,setEdits]=useState(null);
  function onBillingChange(row){
    const base=snapshot.value;
    if(!base?.value.loads.some(l=>l.id===row.load_id))return;
    setEdits(old=>{
      const rows=old?.base===base?old.rows:base.value.billing;
      return {base,rows:[...rows.filter(r=>r.load_id!==row.load_id),row]};
    });
  }
  const data=useMemo(()=>{
    const data=snapshot.value?.value;
    if(!data)return null;
    return edits?.base===snapshot.value?{...data,billing:edits.rows}:data;
  },[snapshot.value,edits]);
  // Reuse the visible inbox clock. A new BOL can arrive even when there are
  // no missing-document alerts to trigger a full refresh.
  const showBolAlerts=Boolean(ownerId&&ownerId===viewerId&&!target&&!emailsOpen&&['today','drivers'].includes(page));
  const checks=useInboxRead(queue,signal=>queue(()=>readBolRateAlerts(api,ownerId,viewerId,signal),signal,true),
    [api,ownerId,viewerId,refresh,retry,Math.floor(clock/60000)],{enabled:showBolAlerts});
  const bolAlerts=showBolAlerts&&checks.value?.ownerId===ownerId?checks.value:null;
  const today=useMemo(()=>data&&companyToday(data,now,bolAlerts),[data,now,bolAlerts]);
  const pay=useCompanyPayOverview(api,operators,now,snapshot.value?.value,queue,visible);
  const reviewOwner=showBolAlerts&&page==='today'?ownerId:null;
  const review=useLoadReview(api,reviewOwner,JSON.stringify([refresh,retry]),Math.floor(clock/120000),queue);
  const separateOffice=dispatchSnapshot===undefined&&ownerId&&ownerId===viewerId;
  const source=separateOffice?officeDispatch:dispatchSnapshot;
  const dispatch=!reviewOwner?undefined:source?.owner===reviewOwner&&source.ids===JSON.stringify(operators.map(o=>o.id).sort())?source:null;
  const mail=useBrokerMailHolds(client,reviewOwner,refresh,Math.floor(clock/60000),()=>setRetry(n=>n+1),queue);
  const holds=useMemo(()=>partitionMailHolds(mail.rows,review.report,{today}),[mail.rows,review.report,today]);
  const decisions=useMemo(()=>{
    const base=companyDecisions(today,viewerId===ownerId?brokerActions:[],now);
    return reviewOwner?attentionDecisions(base,operators,review.report,dispatch,holds.active):base;
  },[today,viewerId,ownerId,brokerActions,now,reviewOwner,operators,review.report,dispatch,holds.active]);
  const attentionState=useAttention({today,decisions,brokerActions,ownerId,viewerId});
  const [resolvedBol,setResolvedBol]=useState([]);
  async function resolveBol(item){
    const checkId=item.id.split(':bol-rate:')[1];
    if(!checkId||viewerId!==ownerId)throw Error('Office owner required');
    const {data,error}=await client.rpc('rr_resolve_bol_alert',{p_check_id:checkId,p_load_id:item.loadId});
    if(error||data!==true)throw Error('Unable to resolve');
    setResolvedBol(ids=>[...ids,item.id]);
    setRetry(n=>n+1);
  }
  const controlState={...attentionState,resolveBol,mail,visible:attentionState.visible.filter(i=>!resolvedBol.includes(i.id))};
  // Re-check outstanding paperwork while this inbox is on screen. Leave
  // driver details and in-progress office reviews alone.
  const watchPaperwork=Boolean(snapshot.error||today?.warnings.length||today?.issues.some(item=>
    ['missing-bol','missing-pod'].includes(item.kind)||item.kind.startsWith('stop-workflow:')));
  const activeTrips=today?.drivers.some(driver=>driver.activeCount>0);
  useEffect(()=>{
    if(!visible)return;
    function tick(resuming,reconnecting=false){
      if(document.visibilityState!=='visible')return;
      const time=Date.now();
      setClock(time);
      const age=time-lastTime.current;
      if(reconnecting||((resuming||watchPaperwork)&&age>=59000)||(activeTrips&&age>=119000)){
        lastTime.current=time;
        setRetry(n=>n+1);
      }
    }
    const interval=setInterval(()=>tick(false),60000);
    const foreground=()=>tick(true);
    const online=()=>tick(true,true);
    document.addEventListener('visibilitychange',foreground);
    window.addEventListener('online',online);
    return ()=>{clearInterval(interval);document.removeEventListener('visibilitychange',foreground);window.removeEventListener('online',online);};
  },[visible,watchPaperwork,activeTrips]);
  const waiting=!today&&!snapshot.error;
  const [linkNotice,setLinkNotice]=useState('');
  useEffect(()=>{
    const url=new URL(window.location.href);
    const id=url.searchParams.get('invoiceLoad')?.toLowerCase();
    if(!id||waiting||target||!operators.length)return;
    let live=true;
    async function locate(){
      let operatorId=today?.drivers.find(d=>d.loads.some(l=>l.id===id))?.operatorId;
      if(!operatorId&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)){
        try{
          const {data,error}=await client.from('rr_lease_loads').select('id,operator_id,load_number,broker_rules,status,cancelled_at').eq('id',id)
            .in('operator_id',operators.map(o=>o.id)).maybeSingle();
          if(!error&&data?.id===id&&!isRetiredTestLoad(data)&&operators.some(o=>o.id===data.operator_id))operatorId=data.operator_id;
        }catch{ /* Keep the inbox available if the linked load is no longer visible. */ }
      }
      if(!live)return;
      const current=new URL(window.location.href);
      current.searchParams.delete('invoiceLoad');
      window.history.replaceState(window.history.state,'',current);
      if(operatorId)setTarget({operatorId,loadId:id,focus:'load'});
      else setLinkNotice('This load is unavailable in the current company.');
    }
    locate();
    return ()=>{live=false;};
  },[client,scope,today,waiting,target]);
  // Restore the originating row before the first paint, so it cannot steal
  // focus back after a tap in Search on a slow return from a driver.
  useLayoutEffect(()=>{
    if(['invoice','settlement'].includes(target?.focus)){
      anchor.current?.focus({preventScroll:true});
      anchor.current?.scrollIntoView({block:'start'});
    }else if(!target&&returnTo.current&&!waiting){
      const {y,id}=returnTo.current;
      returnTo.current=null;
      const button=Array.from(anchor.current?.querySelectorAll('[data-return]')||[]).find(b=>b.dataset.return===id);
      button?.querySelector('button')?.focus({preventScroll:true});
      window.scrollTo(0,y);
    }
  },[target,waiting]);
  function open(id,next){
    returnTo.current={y:window.scrollY,id};
    if(next.operatorId)onSelectOperator?.(next.operatorId);
    setTarget(next);
  }
  function back(){setTarget(null);setRetry(n=>n+1);}
  if(['invoice','settlement'].includes(target?.focus))return <section className={s.review}>
    <button type="button" ref={anchor} className={s.back} onClick={back}>‹ Inbox</button>
    <CompanyIssueHelp item={target.attention}/>
    {target.focus==='settlement'?renderSettlement(target):renderInvoice(target.loadId,target.operatorId||snapshot.value?.value.loads.find(l=>l.id===target.loadId)?.operator_id)}
  </section>;
  if(emailsOpen)return <section className={s.review} aria-label="Company Emails">
    <button type="button" className={s.back} onClick={()=>setEmailsOpen(false)}>‹ Inbox</button>
    <CompanyEmails/>
  </section>;
  if(target)return <CompanyDirectory viewerId={viewerId} operators={operators} refresh={refresh} onBillingChange={onBillingChange}
    target={{...target,drafts:snapshot.value?.value.drafts,onInvoice:loadId=>setTarget({focus:'invoice',loadId,operatorId:target.operatorId})}} onExit={back} summary={today?.drivers||[]}/>;
  const q=compact(query);
  const drivers=today?.drivers||[];
  const rows=drivers.flatMap(d=>{
    if(filter==='active'&&!d.active)return [];
    // Only an explicit search may replace the current trip with a historical match.
    // Alerts have their own shortcuts above and never select the driver's trip.
    const byName=matches(q,d.name,d.operator.company_name);
    const group=filter==='active'?[d.active]:d.loads;
    const hits=byName?[]:group.filter(l=>matchLoad(l,q)||d.invoicedLoads.some(i=>i.id===l.id&&matches(q,i.invoice_number)));
    const match=hits.find(l=>l.id===d.active?.id)||hits[0];
    if(!byName&&!match&&!matches(q,d.nextStop?.place,d.nextStop?.address))return [];
    return [{d,load:match||d.active,match:hits.length===1?match:null}];
  }).sort((a,b)=>Number(Boolean(b.d.active))-Number(Boolean(a.d.active))||
    (Date.parse(b.load?.updated_at)||0)-(Date.parse(a.load?.updated_at)||0));
  const issues=controlState.visible.filter(i=>{
    if(!q||matches(q,i.driverName,i.title,i.detail,i.loadNumber,'#'+i.loadNumber))return true;
    return drivers.find(d=>d.operatorId===i.operatorId)?.loads.some(l=>l.id===i.loadId&&matchLoad(l,q));
  });
  function openItem(item){
    if(item.kind==='load-review'||item.kind==='dispatch-check'||item.kind==='broker-holds')return open(item.id,{
      operatorId:item.operatorId,loadId:item.loadId,focus:item.focus,stopKey:item.stopKey,issue:item.issue,attention:item});
    if(item.kind==='settlement')return open(item.id,{...item,focus:'settlement',attention:item});
    const focus=item.kind==='bol-rate'?'documents':item.stopKey?'stop':item.target==='invoice'?'invoice':item.kind==='review-pod'?'documents':
      item.kind==='firstline-receipt'?'billing':'load';
    const draft=snapshot.value?.value.drafts.find(d=>d.load_id===item.loadId);
    open(item.id,{operatorId:item.operatorId,loadId:item.loadId,stopKey:item.stopKey,focus,
      issue:item.kind,attention:item.kind==='bol-rate'?{...item,detail:<>{item.detail}<ResolveBol item={item} onResolve={async current=>{await resolveBol(current);back();}}/></>}:item,onCoverage:item.kind==='missing-pod'&&draft?.status==='pending_review'?
        ()=>setTarget({operatorId:item.operatorId,loadId:item.loadId,focus:'invoice'}):null});
  }
  const overview=page==='today';
  function navigate(next,group='all',keepSearch=false){
    setPage(next);setInvoiceFilter(group);
    if(!keepSearch)setQuery('');
    setFilter('all');setExpanded(false);
    window.scrollTo(0,0);
  }
  const groups=attentionGroups(issues);
  const status=attentionStatus({waiting,error:snapshot.error,warnings:today?.warnings.length||(!review.pending&&!waiting&&holds.unverified.length),review,dispatch,
    bolPending:mail.pending||(showBolAlerts&&(!bolAlerts||brokerActions===undefined)),bolError:showBolAlerts&&checks.error,brokerError:brokerActions===null||mail.error});
  const showIssue=item=><Issue key={item.id} item={item} open={()=>openItem(item)} control={controlState}/>;
  const attention=<section className={s.attention} aria-label="Needs Attention" aria-busy={status==='checking'}>
      <div className={s.sectionHead}><h3>Needs Attention</h3>
        {(status==='ready'||groups.length>0)&&<span className={s.count}>{groups.length}</span>}
        {groups.length>2&&<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?'Show less':'See all '+groups.length}</button>}
      </div>
      {status==='checking'&&<p role="status" className={s.note}>Checking stops and documents…</p>}
      {snapshot.error?<p role="alert" className={s.note}>
        {today?'Showing saved inbox data from '+inboxDate(snapshot.value.time,now)+' CT.':'Couldn’t check the inbox.'} <button type="button" onClick={done}>Retry</button>
      </p>:status==='partial'&&<p className={s.note} role="status">Some checks are incomplete. Alerts may be out of date.</p>}
      {mail.error&&<p className={s.note} role="alert">{mail.error} <button type="button" onClick={mail.retry}>Refresh</button></p>}
      {!groups.length&&status==='ready'&&<p className={s.note}>{q?'No matching items.':controlState.history.length?'No other alerts to show.':'No open alerts for the loads checked.'}</p>}
      {(expanded?groups:groups.slice(0,2)).map(({id,items})=><div key={id}>
        {showIssue(items[0])}
        {items.length>1&&<details className={s.resolved}><summary>{items.length-1} more for #{items[0].loadNumber}</summary>{items.slice(1).map(showIssue)}</details>}
      </div>)}
      {brokerActions===null&&<p className={s.note}>Broker requests unavailable. Check office email.</p>}
      <AttentionHistory control={controlState}/>
      {holds.unverified.length>0&&!review.pending&&!waiting&&<details className={s.resolved}>
        <summary>Arrival notices awaiting verification · {holds.unverified.length}</summary>
        {holds.unverified.map(row=><div key={row.jobId}>
          <p className={s.note}>#{row.loadNumber} · {inboxDate(row.createdAt,now)} CT. Check delivery history before sending.</p>
          <HoldControls rows={[row]} mail={mail}/>
        </div>)}
        <button type="button" onClick={review.reload}>Retry verification</button>
      </details>}
      {holds.history.length>0&&<details className={s.resolved}>
        <summary>Past arrival notices · {holds.history.length}</summary>
        {holds.history.map(row=><div key={row.jobId}>
          <p className={s.note}>#{row.loadNumber} · {row.label} · {inboxDate(row.createdAt,now)} CT. Delivery completed and POD handled separately. Arrival email remains on hold.</p>
          <HoldControls rows={[row]} mail={mail}/>
        </div>)}
      </details>}
    </section>;
  const roster=<section className={s.roster} aria-label="My Drivers" aria-busy={waiting}>
      <div className={s.sectionHead}>
        <h3>My Drivers</h3>{today&&<span className={s.count}>{rows.length}</span>}
        <div role="group" aria-label="Filter drivers" className={s.filters}>
          {Object.entries({all:'All Drivers',active:'Active'}).map(([id,label])=>
            <button type="button" key={id} aria-pressed={filter===id} onClick={()=>setFilter(id)}>{label}</button>)}
        </div>
      </div>
      {rows.map(({d,load,match})=>{
        const own=overview?[]:controlState.visible.filter(i=>i.operatorId===d.operatorId);
        return <div key={d.operatorId} className={s.driverRow} data-return={d.operatorId}>
          <Driver d={d} load={load} expanded={!overview} pay={driverPaySummary(pay,d.operatorId)}
            grossDelivered={!overview?deliveredGrossCents(d,data,now):null}
            onOpen={()=>open(d.operatorId,match?{operatorId:d.operatorId,loadId:match.id,focus:'load'}:{operatorId:d.operatorId,focus:'driver'})}/>
          {own.map(issue=><Issue key={issue.id} item={issue} open={()=>openItem(issue)} control={controlState}/>)}
        </div>;
      })}
      {today&&!rows.length&&<p className={s.note}>{!drivers.length?'No drivers assigned.':'No matching drivers.'}</p>}
      {snapshot.error&&operators.map(o=><button key={o.id} type="button" className={s.fallback} onClick={()=>open(o.id,{operatorId:o.id,focus:'driver'})}>{o.driver_name||o.company_name}<Icon name="arrow"/></button>)}
      {!overview&&<AttentionHistory control={controlState}/>}
    </section>;
  const invoices=today&&<CompanyInvoiceOverview today={today} data={data} query={query}
    ownerScope={ownerId&&ownerId===viewerId&&!snapshot.error?ownerId:null}
    compact={overview} filter={invoiceFilter} onFilter={setInvoiceFilter}
    onOpen={(operatorId,loadId)=>open('billing:'+loadId,{operatorId,loadId,focus:'billing'})}
    onReview={(operatorId,loadId)=>open('billing:'+loadId,{operatorId,loadId,focus:'invoice'})}
    onSeeAll={key=>navigate('invoices',key,true)}/>;
  const payments=today&&<CompanyPayOverview state={pay} drivers={drivers} now={now} snapshot={snapshot.error?null:data} compact={overview}
    onOpen={(operatorId,payWeek)=>open('week:'+operatorId+':'+payWeek,{operatorId,focus:'driver',payWeek})}
    onSeeAll={()=>navigate('pay')}/>;
  return <section className={s.inbox} aria-label="Company inbox" ref={anchor}>
    {separateOffice&&<DispatchWarnings client={client.networkClient||client} operators={operators} owner={ownerId} onSnapshot={setOfficeDispatch}/>}
    {linkNotice&&<p role="alert" className={s.note}>{linkNotice}</p>}
    {!embedded&&<div className={s.brand}><h1>MyLoad · Inbox</h1><InboxRefresh onRefresh={done}/></div>}
    <div className={control.caption}><strong>Company Control</strong><span>{dateLabel.format(now)} · CT</span></div>
    <nav className={control.tabs} aria-label="Company Control">
      {Object.entries(pages).map(([id,label])=><button type="button" key={id} aria-pressed={id===page} onClick={()=>navigate(id)}>
        <Icon name={id} size={20}/>{label}
      </button>)}
    </nav>
    <div className={control.actions}>
      <CompanyRateImport key={ownerId} compact client={client} operators={operators} ownerId={ownerId} done={done}
        rateMailEnabled={Boolean(ownerId&&viewerId===ownerId)}>
        {viewerId===ownerId&&<button type="button" aria-label="Emails · Sent & Replies" className={control.mail}
          onClick={()=>{setEmailsOpen(true);window.scrollTo(0,0);}}><Icon name="mail" size={17}/>Emails</button>}
      </CompanyRateImport>
    </div>
    <ReturnHolds client={client} refresh={refresh} done={done}
      onReview={loadId=>open('return-invoice:'+loadId,{loadId,focus:'invoice',operatorId:data?.loads.find(l=>l.id===loadId)?.operator_id})}/>
    {page!=='pay'&&<div className={s.search}><Icon name="search"/><input type="search" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck="false"
      aria-label="Search driver, load number, broker or city" placeholder={page==='invoices'?'Search invoice, load #, broker or driver…':'Search driver, load #, broker or city…'} value={query} onChange={e=>setQuery(e.target.value)}/></div>}
    {!overview&&(waiting?<p role="status" className={s.note}>Checking records…</p>:snapshot.error&&
      <p role="alert" className={s.note}>Couldn’t refresh. <button type="button" onClick={done}>Retry</button></p>)}
    {!!today?.warnings.length&&<details className={s.warn}><summary>Some checks are incomplete</summary>{today.warnings.map(w=><p key={w}>{w}</p>)}<button type="button" onClick={done}>Check again</button></details>}
    {showBolAlerts&&checks.error&&<p role="alert" className={s.note}>BOL alerts may be out of date. <button type="button" onClick={done}>Refresh</button></p>}
    {controlState.error&&<p role="alert" className={s.note}>{controlState.error}</p>}
    {controlState.notice&&(overview||page==='drivers')&&<p role="status" className={s.note}>{controlState.notice}</p>}
    {overview&&ownerId&&viewerId===ownerId&&<LoadReview key={ownerId} client={client} check={review}
      query={query} open={open} showEmail={()=>{setEmailsOpen(true);window.scrollTo(0,0);}}/>}
    {overview?<div className={control.columns}>
      <div>{attention}{roster}</div>
      {!q&&<div>{invoices}{payments}</div>}
    </div>:page==='drivers'?roster:page==='invoices'?invoices:payments}
    {viewerId===ownerId&&<NartaAIControl client={client} openOpsLoad={a=>open('ops:'+a.loadId,{operatorId:a.operatorId,loadId:a.loadId,stopKey:a.stopKey||undefined,focus:a.stopKey?'stop':'load'})}
      openInvoice={loadId=>open('auto-invoice:'+loadId,{loadId,focus:'invoice',operatorId:data?.loads.find(l=>l.id===loadId)?.operator_id})}>
      <BrokerWatch client={client} onActions={setBrokerActions} archiveRef={controlState.archiveRef} openLoad={a=>open('broker-watch:'+a.loadId,{operatorId:a.operatorId,loadId:a.loadId,focus:'load',issue:'broker-email'})}/>
    </NartaAIControl>}
    <div className={s.foot}>{today&&<p>Active and recent loads · Updated {inboxDate(snapshot.value.time,now)} CT</p>}

      <button type="button" className={s.tools} onClick={openOffice}><Icon name="tools"/>Office tools<Icon name="arrow" size={15}/></button>
      {tools}{team}
    </div>
  </section>;
}
