'use client';
import {useEffect,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import s from './companyEmails.module.css';

const resendUrl='https://resend.com/emails';
const inboxUrl='https://outlook.live.com/mail/0/inbox';
const money=cents=>Number.isFinite(cents)?new Intl.NumberFormat('en-US',
  {style:'currency',currency:'USD'}).format(cents/100):'';
const chicago=value=>{
  const date=new Date(value);
  return Number.isFinite(date.valueOf())?new Intl.DateTimeFormat('en-US',
    {timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(date):'';
};
const labels={submitted:'Submitted',delivered:'Delivered',delayed:'Delayed',
  bounced:'Bounced',complained:'Spam complaint'};
export default function CompanyEmails(){
  const client=usePortalClient();
  const [list,setList]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(true);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let active=true;
    setBusy(true);setError('');
    client.rpc('rr_company_resend_email_activity').then(({data,error})=>{
      if(!active)return;
      if(error||!Array.isArray(data))throw Error('Could not read email activity');
      setList(data);
    }).catch(()=>{
      if(active){setList([]);setError('Could not load invoice send records. You can still check Resend directly.');}
    }).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[client,refresh]);
  return <section className={s.center} aria-label="Company emails">
    <header className={s.heading}>
      <h2>Emails</h2>
      <p>Manage Narta Express outgoing messages and replies.</p>
    </header>
    <div className={s.account}>
      <div><small>Business sender</small><strong>docs@nartaexpress.com</strong></div>
      <div><small>Replies &amp; CC</small><strong>nartaexpress@hotmail.com</strong></div>
    </div>
    <div className={s.links}>
      <a href={resendUrl} target="_blank" rel="noopener noreferrer">
        <span><b>Sent emails</b><small>Open Resend to check Delivered, Bounced, and message details.</small></span>
        <span aria-hidden="true">↗</span>
      </a>
      <a href={inboxUrl} target="_blank" rel="noopener noreferrer">
        <span><b>Replies in Hotmail</b><small>FirstLine and broker replies arrive in the existing office inbox.</small></span>
        <span aria-hidden="true">↗</span>
      </a>
    </div>
    <p className={s.notice}>
      Direct incoming email for docs@nartaexpress.com is currently off.
      Senders who press Reply reach nartaexpress@hotmail.com.
    </p>
    <section aria-label="Invoice email history" className={s.history}>
      <div className={s.titleRow}><h3>Invoice email history</h3>
        <button type="button" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>{busy?'Checking…':'Refresh'}</button>
      </div>
      {busy&&<p role="status">Checking recent sends…</p>}
      {error&&<p role="alert">{error}</p>}
      {!busy&&!error&&!list.length&&<p>No invoice emails sent through the new Resend system yet.
        Older Hotmail submissions remain in Hotmail and in the MyLoad load records.</p>}
      {!busy&&list.map(item=><article className={s.email} key={item.providerId}>
        <div className={s.line}><strong>{item.invoiceNumber}</strong>
          <span className={s.status} data-status={item.state}>{labels[item.state]||'Check Resend'}</span></div>
        <span>{item.broker||'FirstLine'} · Load #{item.loadNumber}</span>
        <div className={s.subline}><span>{money(item.amountCents)} · {chicago(item.submittedAt)} CT</span>
          <span>To: {item.recipient}</span></div>
        {item.state==='submitted'&&<small>Submitted to Resend. Open Sent emails above for the latest delivery status.</small>}
      </article>)}
    </section>
  </section>;
}
