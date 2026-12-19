'use client';

import React,{useEffect,useRef,useState} from 'react';

const values=items=>[...new Set((Array.isArray(items)?items:[]).filter(s=>typeof s==='string'&&s.trim()))];
const tones={
  warning:['#fff1e9','#8a220e','#ce4622'],
  pending:['#fff6d9','#664200','#c68610'],
  clear:['#e1f7ec','#095638','#20845c'],
};

// Compare identifiers as strings so a leading zero is never discarded.
export function PickupPoResult({item,loadNumber,number,retry}) {
  if(item.status==='no_po')return null;
  const expected=values(item.expected),found=new Set(values(item.found));
  const missing=values(item.missing),extra=values(item.extra);
  const matched=expected.filter(n=>found.has(n)).length;
  const pending=item.status==='checking' || item.status==='sync';
  const clear=item.status==='clear' && expected.length>0 && matched===expected.length && !missing.length && !extra.length;
  const [background,color,accent]=tones[clear?'clear':pending?'pending':'warning'];
  const title=clear?'All POs matched':item.status==='sync'?'Waiting for BOL sync':
    pending?'Checking pickup POs…':item.status==='missing'?'Check POs before leaving':'Verify POs manually';
  return <section role={pending||clear?'status':'alert'} aria-atomic="true"
    style={{background,color,borderLeft:'5px solid '+accent,borderRadius:12,padding:'12px 14px',
      display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere',fontSize:15,lineHeight:1.4,marginBottom:10}}>
    <small style={{color,fontWeight:650}}>Load #{loadNumber}{number?' · Pickup '+number:''}
      {expected.length>0?' · '+matched+'/'+expected.length+' matched':''}</small>
    <strong style={{fontSize:17,color}}>{title}</strong>
    {missing.length>0&&<div><b>{item.status==='missing'?'Not found on the BOL':'Verify on the original BOL'}</b><div style={{fontVariantNumeric:'tabular-nums'}}>{missing.join(', ')}</div></div>}
    {extra.length>0&&<div><b>Additional POs on the BOL</b><div style={{fontVariantNumeric:'tabular-nums'}}>{extra.join(', ')}</div></div>}
    {!clear&&<div>{pending?'Wait for the check or compare every BOL page with the rate confirmation before leaving.':
      'Compare all pages with the rate confirmation. Check any difference with the shipper and dispatch before leaving.'}</div>}
    {!clear&&retry&&<button type="button" onClick={retry} style={{minHeight:44,justifySelf:'start',
      background:'transparent',border:'1px solid currentColor',color,borderRadius:8,padding:'6px 14px'}}>Check again</button>}
  </section>;
}

// Stay mounted when Finish advances the driver from pickup to delivery.
// A status refresh cannot start a review, send mail, or complete a stop.
export default function PickupPoStatus({client,load,stops,submission}) {
  const [snapshot,setSnapshot]=useState(null),[revision,setRevision]=useState(0);
  const banner=useRef(null),previous=useRef(null);
  const pickups=(stops||[]).filter(s=>s.kind==='pickup');
  const syncing=pickups.find(s=>s.finishPending||s.finishHeld);
  const active=pickups.some(s=>s.arrivedAt&&!s.doneAt);
  const trigger=JSON.stringify(pickups.map(s=>[s.key,!!s.doneAt,!!s.finishPending,!!s.finishHeld,s.bolFiles?.length]));
  const waitingKey=submission?.stopKey || syncing?.key;
  useEffect(()=>{
    let closed=false,running=false,timer,controller,attempt=0;
    const schedule=delay=>{if(!closed)timer=setTimeout(refresh,delay);};
    async function refresh(){
      if(closed||running||document.visibilityState==='hidden')return;
      clearTimeout(timer);
      running=true;
      let deadline;
      try{
        if(navigator.onLine===false)throw Error();
        controller=new AbortController();
        deadline=setTimeout(()=>controller.abort(),12000);
        const {data,error}=await client.rpc('rr_pickup_po_status',{p_load_id:load.id}).abortSignal(controller.signal);
        if(closed)return;
        if(!error&&data===null){setSnapshot({disabled:true,rows:[]});return;}
        if(error||!Array.isArray(data))throw Error();
        const last=previous.current;
        // An offline resubmission may briefly return the preceding packet's result.
        // Do not give the driver a stale all-clear, even with clock skew.
        const rows=data.filter(row=>row?.stopKey&&
          !(row.stopKey===syncing?.key&&['clear','no_po'].includes(row.status))&&
          (!submission||row.stopKey!==submission.stopKey||last?.submission===submission||
            !last?.rows.some(old=>old.stopKey===row.stopKey&&old.updatedAt===row.updatedAt)));
        const waiting=!!waitingKey&&!rows.some(row=>row.stopKey===waitingKey);
        if(!waiting)previous.current={rows,submission};
        setSnapshot({rows,submission,delayed:attempt>=12});
        if(waiting||rows.some(r=>r.status==='checking'))schedule(attempt++<12?2500:15000);
        else if(active)schedule(15000);
        else if(load.status==='picked_up'||rows.length)schedule(90000);
      }catch{
        if(!closed){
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
  },[client,load.id,load.status,trigger,active,waitingKey,syncing?.key,submission,revision]);

  const rows=(snapshot?.rows||[]).filter(row=>(row.stopKey!==waitingKey||snapshot.submission===submission)&&
    !(row.stopKey===syncing?.key&&['clear','no_po'].includes(row.status)));
  if(waitingKey&&!rows.some(r=>r.stopKey===waitingKey))rows.push({stopKey:waitingKey,
    status:snapshot?.offline||syncing?'sync':snapshot?.delayed?'unclear':'checking'});
  useEffect(()=>{
    if(submission&&!snapshot?.disabled)banner.current?.scrollIntoView?.({block:'nearest'});
  },[submission]);
  if(snapshot?.disabled||!rows.some(row=>row.status!=='no_po'))return null;
  return <div ref={banner}>{rows.map(row=><PickupPoResult key={row.stopKey} item={row}
    number={pickups.find(s=>s.key===row.stopKey)?.number} loadNumber={load.load_number}
    retry={()=>setRevision(n=>n+1)}/>)}</div>;
}
