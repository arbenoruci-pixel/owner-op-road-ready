'use client';

import React,{useEffect,useRef,useState} from 'react';

const values=items=>[...new Set((Array.isArray(items)?items:[]).filter(s=>typeof s==='string'&&s.trim()))];
const tones={
  warning:['#fff1e9','#8a220e','#ce4622'],
  pending:['#fff6d9','#664200','#c68610'],
  clear:['#e1f7ec','#095638','#20845c'],
};

const finalState=row=>['clear','no_po','manual','dismissed'].includes(row.status);
const paperTime=value=>{
  const date=new Date(value);
  return value&&Number.isFinite(date.getTime())?date.toLocaleString('en-US',{
    month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/Chicago',timeZoneName:'short',
  }):'';
};

// This is the driver's own attestation. A scan result or an office dismissal
// cannot supply it, and an interrupted write is never displayed as a success.
export function PickupPoResult({item,loadNumber,number,retry,confirm,saving,failure}) {
  if(item.status==='no_po')return null;
  const expected=values(item.expected),found=new Set(values(item.found));
  const missing=values(item.missing),extra=values(item.extra);
  const matched=expected.filter(n=>found.has(n)).length;
  const pending=item.status==='checking' || item.status==='sync';
  const clear=item.status==='clear' && expected.length>0 && matched===expected.length && !missing.length && !extra.length;
  const manual=item.status==='manual', dismissed=item.status==='dismissed';
  const quiet=manual||dismissed;
  const [background,color,accent]=quiet?['#e9f2fc','#133e69','#3268aa']:tones[clear?'clear':pending?'pending':'warning'];
  const title=manual?'POs checked manually':dismissed?'PO alert closed by dispatch':
    clear?'All POs matched':item.status==='sync'?'Waiting for BOL sync':
    pending?'Checking pickup POs…':item.status==='missing'?'Check POs before leaving':'Verify POs manually';
  const eligible=confirm&&item.canConfirm===true&&item.revision&&['unclear','missing','dismissed'].includes(item.status);
  const button={minHeight:46,background:'transparent',border:'1px solid currentColor',color,
    fontSize:15,fontWeight:700,borderRadius:9,padding:'8px 14px',minWidth:0};
  return <section role={pending||clear||quiet?'status':'alert'} aria-atomic="true" aria-busy={!!saving}
    data-operator-update-pending={saving||undefined}
    style={{background,color,borderLeft:'5px solid '+accent,borderRadius:12,padding:'12px 14px',
      display:'grid',gap:7,minWidth:0,overflowWrap:'anywhere',fontSize:15,lineHeight:1.4,marginBottom:10}}>
    <small style={{color,fontWeight:650}}>Load #{loadNumber}{number?' · Pickup '+number:''}
      {!quiet&&expected.length>0?' · '+matched+'/'+expected.length+' matched by scan':''}</small>
    <strong style={{fontSize:17,color}}>{title}</strong>
    {manual&&<div>{item.confirmedBy||'Driver'} · {paperTime(item.confirmedAt)}</div>}
    {!quiet&&!pending&&!clear&&<>
      {missing.length>0&&<div><b>{item.status==='missing'?'Not found on the BOL':'Verify on the original BOL'}</b><div style={{fontVariantNumeric:'tabular-nums'}}>{missing.join(', ')}</div></div>}
      {extra.length>0&&<div><b>Additional POs on the BOL</b><div style={{fontVariantNumeric:'tabular-nums'}}>{extra.join(', ')}</div></div>}
      <div>Check all paper bills against the rate confirmation. Resolve any difference with the shipper and dispatch before leaving.</div>
    </>}
    {pending&&<div>Wait for the check or compare every BOL page with the rate confirmation before leaving.</div>}
    {eligible&&<>
      {!!expected.length&&<details><summary style={{color,cursor:'pointer',padding:'6px 0'}}>View {expected.length} expected {expected.length===1?'PO':'POs'}</summary>
        <div style={{fontVariantNumeric:'tabular-nums'}}>{expected.join(', ')}</div></details>}
      <div style={{fontWeight:650}}>I checked {expected.length>1?'all '+expected.length+' POs':expected.length===1?'the PO':'all POs'} on the paper bills and resolved any differences.</div>
    </>}
    {failure&&<div role="alert" style={{color:'#852511'}}>{failure}</div>}
    {(eligible||(!clear&&!quiet&&retry))&&<div style={{display:'flex',flexWrap:'wrap',gap:8}}>
      {eligible&&<button type="button" disabled={!!saving} onClick={()=>confirm(item)}
        style={{...button,background:'#174b8d',color:'#fff',borderColor:'#174b8d',flex:'1 1 120px'}}>{saving?'Saving…':'Confirm'}</button>}
      {!clear&&!quiet&&retry&&<button type="button" disabled={!!saving} onClick={retry} style={button}>Check again</button>}
    </div>}
  </section>;
}

// Stay mounted when Finish advances the driver from pickup to delivery.
// A status refresh cannot start a review, send mail, or complete a stop.
export default function PickupPoStatus({client,load,stops,submission,driver=false}) {
  const [snapshot,setSnapshot]=useState(null),[revision,setRevision]=useState(0);
  const banner=useRef(null),previous=useRef(null);
  const pendingWrite=useRef(null),readVersion=useRef(0);
  const [action,setAction]=useState(null);
  const pickups=(stops||[]).filter(s=>s.kind==='pickup');
  const syncing=pickups.find(s=>s.finishPending||s.finishHeld);
  const active=pickups.some(s=>s.arrivedAt&&!s.doneAt);
  const trigger=JSON.stringify(pickups.map(s=>[s.key,!!s.doneAt,!!s.finishPending,!!s.finishHeld,s.bolFiles?.length]));
  const waitingKey=submission?.stopKey || syncing?.key;
  useEffect(()=>{
    setAction(null);
    return ()=>{pendingWrite.current?.abort();pendingWrite.current=null;};
  },[client,load.id,driver,trigger,submission]);

  async function confirm(item){
    if(!driver||!item.canConfirm||!item.revision||pendingWrite.current||syncing?.key===item.stopKey)return;
    const token={key:item.stopKey,revision:item.revision};
    if(navigator.onLine===false){setAction({...token,error:'Connect to the internet and tap Confirm again.'});return;}
    const controller=new AbortController();
    pendingWrite.current=controller;
    readVersion.current++;
    const deadline=setTimeout(()=>controller.abort(),15000);
    setAction({...token,saving:true});
    try{
      const {data,error}=await client.rpc('rr_confirm_pickup_pos',{
        p_load_id:load.id,p_stop_key:item.stopKey,p_revision:item.revision,
      }).abortSignal(controller.signal);
      if(pendingWrite.current!==controller)return;
      if(error)throw Error();
      if(data?.status!=='manual'||data.stopKey!==item.stopKey||!data.confirmedAt){
        setAction({...token,error:'Confirmation not saved. Review the latest PO check.'});
        return;
      }
      setSnapshot(old=>({...old,rows:old.rows.map(row=>row.stopKey===item.stopKey&&row.revision===item.revision?data:row)}));
      setAction(null);
    }catch{
      if(pendingWrite.current===controller)setAction({...token,error:'Could not verify confirmation. Reconnect and tap Confirm again.'});
    }finally{
      clearTimeout(deadline);
      if(pendingWrite.current===controller){
        pendingWrite.current=null;
        setRevision(n=>n+1);
      }
    }
  }

  useEffect(()=>{
    let closed=false,running=false,timer,controller,attempt=0;
    const schedule=delay=>{if(!closed)timer=setTimeout(refresh,delay);};
    async function refresh(){
      if(closed||running||document.visibilityState==='hidden')return;
      clearTimeout(timer);
      running=true;
      const version=readVersion.current;
      let deadline;
      try{
        if(navigator.onLine===false)throw Error();
        controller=new AbortController();
        deadline=setTimeout(()=>controller.abort(),12000);
        const {data,error}=await client.rpc('rr_pickup_po_status',{p_load_id:load.id}).abortSignal(controller.signal);
        if(closed||version!==readVersion.current||pendingWrite.current)return;
        if(!error&&data===null){setSnapshot({disabled:true,rows:[]});return;}
        if(error||!Array.isArray(data))throw Error();
        const last=previous.current;
        // An offline resubmission may briefly return the preceding packet's result.
        // Do not give the driver a stale all-clear, even with clock skew.
        const rows=data.filter(row=>row?.stopKey&&
          !(row.stopKey===syncing?.key&&finalState(row))&&
          (!submission||row.stopKey!==submission.stopKey||last?.submission===submission||
            !last?.rows.some(old=>old.stopKey===row.stopKey&&old.updatedAt===row.updatedAt)));
        const waiting=!!waitingKey&&!rows.some(row=>row.stopKey===waitingKey);
        if(!waiting)previous.current={rows,submission};
        setSnapshot({rows,submission,delayed:attempt>=12});
        if(waiting||rows.some(r=>r.status==='checking'))schedule(attempt++<12?2500:15000);
        else if(active)schedule(15000);
        else if(load.status==='picked_up'||rows.length)schedule(90000);
      }catch{
        if(!closed&&version===readVersion.current&&!pendingWrite.current){
          setSnapshot(old=>({...old,offline:true}));
          if(navigator.onLine!==false)schedule(15000);
        }
      }finally{clearTimeout(deadline);running=false;}
    }
    const resume=()=>{if(document.visibilityState!=='hidden')void refresh();};
    void refresh();
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    return ()=>{closed=true;clearTimeout(timer);controller?.abort();
      document.removeEventListener('visibilitychange',resume);window.removeEventListener('online',resume);};
  },[client,load.id,load.status,driver,trigger,active,waitingKey,syncing?.key,submission,revision]);

  const rows=(snapshot?.rows||[]).filter(row=>(row.stopKey!==waitingKey||snapshot.submission===submission)&&
    !(row.stopKey===syncing?.key&&finalState(row)));
  if(waitingKey&&!rows.some(r=>r.stopKey===waitingKey))rows.push({stopKey:waitingKey,
    status:snapshot?.offline||syncing?'sync':snapshot?.delayed?'unclear':'checking'});
  useEffect(()=>{
    if(submission&&!snapshot?.disabled)banner.current?.scrollIntoView?.({block:'nearest'});
  },[submission]);
  if(snapshot?.disabled||!rows.some(row=>row.status!=='no_po'))return null;
  return <div ref={banner}>{rows.map(row=>{
    const stop=pickups.find(s=>s.key===row.stopKey);
    const activeAction=action?.key===row.stopKey&&action.revision===row.revision;
    return <PickupPoResult key={row.stopKey} item={row} number={stop?.number} loadNumber={load.load_number}
      confirm={driver&&stop&&!stop.finishPending&&!stop.finishHeld&&!snapshot?.offline?confirm:null}
      saving={!!pendingWrite.current&&activeAction&&action.saving}
      failure={activeAction&&row.status!=='manual'?action.error:null}
      retry={()=>setRevision(n=>n+1)}/>;
  })}</div>;
}
