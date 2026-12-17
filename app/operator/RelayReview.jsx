'use client';

import React, {useEffect, useRef, useState} from 'react';
import {money} from './Step3Workspace.jsx';
import css from './relayWeekDetail.module.css';

// Keep receipts online and separate from the cached pay and payout records.
export function useRelayReviews(client, operatorId, enabled, refresh) {
  const [state,setState] = useState(null);
  const [revision,setRevision] = useState(0);
  const serial = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true, timer;
    async function read() {
      clearTimeout(timer);
      const current = ++serial.current;
      if (document.hidden) return;
      try {
        const {data,error} = await client.rpc('rr_relay_driver_review',{p_operator_id:operatorId});
        if (error || !Array.isArray(data)) throw Error();
        if (live && serial.current===current) {
          setState({operatorId,items:data});
          if (data.some(item=>!item.isDriver && !item.confirmedAt)) timer=setTimeout(read,30000);
        }
      } catch {
        if (live && serial.current===current) setState({operatorId,error:true});
      }
    }
    read();
    document.addEventListener('visibilitychange',read);
    window.addEventListener('online',read);
    return () => {
      live=false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',read);
      window.removeEventListener('online',read);
    };
  },[client,operatorId,enabled,refresh,revision]);

  function retry(){ setRevision(n=>n+1); }
  function find(period) {
    if (!enabled || state?.operatorId!==operatorId || !period?.draft) return null;
    if (state.error) return {error:true,retry};
    const entry=state.items.find(item=>item.draftId===period.draft.id && item.reportId===period.report.id);
    if (!entry) return null;
    if (entry.netCents!==period.netCents) return {error:true,retry};
    return {...entry,retry,async confirm(){
      const {data,error}=await client.rpc('rr_relay_driver_review',{
        p_operator_id:operatorId,p_draft_id:entry.draftId,p_net_cents:entry.netCents
      });
      const saved=data?.[0];
      if (error || !saved?.confirmedAt || !saved.isDriver || saved.draftId!==entry.draftId ||
          saved.reportId!==entry.reportId || saved.netCents!==entry.netCents) throw Error();
      ++serial.current;
      setState(prev=>prev?.operatorId===operatorId && prev.items ?
        {...prev,items:prev.items.map(item=>item.draftId===entry.draftId?saved:item)}:prev);
      retry();
    }};
  }
  function inbox(row) {
    if (row.paidDate || row.periods?.length!==1 || row.status!=='Draft') return row;
    const receipt=find(row.periods[0]);
    if (!receipt || receipt.error) return row;
    const status=receipt.confirmedAt ? '✓ Driver confirmed' : receipt.isDriver ? 'Review calculation' : 'Awaiting driver';
    return {...row,status:'Draft · '+status};
  }
  return {find,inbox};
}

export function RelayReview({review,net,driverName,company}) {
  const [asking,setAsking]=useState(false);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const locked=useRef(false);
  if (!review) return null;
  if (review.error || review.netCents!==net) return <div role="alert">
    Could not verify this draft. Refresh Pay to check the current amount.
    <button type="button" className={css.secondary} onClick={review.retry}>Retry</button>
  </div>;
  if (review.confirmedAt) {
    const when=new Date(review.confirmedAt).toLocaleString('en-US',{
      timeZone:'America/Chicago',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'
    });
    return <div className={css.hero} role="status">
      <b>✓ {review.isDriver?'You':driverName || 'Driver'} confirmed {money(net)}</b>
      <span>{when}</span>
      <span>Calculation confirmed. Payment is separate.</span>
    </div>;
  }
  if (!review.isDriver || company) return <div className={css.hero} role="status">
    <b>Awaiting driver confirmation</b>
    <button type="button" className={css.secondary} onClick={review.retry}>Check status</button>
  </div>;
  async function submit(){
    if (locked.current) return;
    locked.current=true;
    setBusy(true);
    try { await review.confirm(); }
    catch { setFailed(true); }
    finally { setBusy(false);locked.current=false; }
  }
  if (failed) return <p role="alert">Confirmation could not be verified. Refresh Pay and check this week again.</p>;
  return <div className={css.hero}>
    <b>{asking?'I agree with the calculation of '+money(net)+'.':'Review your settlement'}</b>
    <span>Your confirmation tells the carrier you agree with this amount. Payment is separate.</span>
    {asking ? <>
      <button type="button" className={css.primary} disabled={busy} onClick={submit}>
        {busy?'Confirming…':'Yes, confirm '+money(net)}
      </button>
      <button type="button" className={css.secondary} disabled={busy} onClick={()=>setAsking(false)}>Go back</button>
    </> : <button type="button" className={css.primary} onClick={()=>setAsking(true)}>Confirm calculation</button>}
  </div>;
}
