'use client';

import {useEffect,useRef,useState} from 'react';
import {PortalSession} from './PortalSession.jsx';
import {pickupOffice} from '../../supabase/functions/rr-pickup-packet/message.js';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {createDemoPickup} from './demoPickup.js';
import PickupWizard from './PickupWizard.jsx';
import DemoDelivery from './DemoDelivery.jsx';
import css from './demoDriver.module.css';

function trainingCopy(data) {
  if (!data?.number || !Array.isArray(data.stops) || data.stops.length!==6 ||
      data.stops.some((s,i)=>s?.kind!==(i?'delivery':'pickup') || !s.place || !s.address) ||
      !data.pdf?.startsWith('JVBERi0')) throw Error('Missing training copy');
  const stops=data.stops.map(({place,address,schedule,zone},i)=>({
    key:'demo-stop-'+i,kind:i?'delivery':'pickup',number:i||1,place,address,schedule,zone,
    ...(i?{}:{terminalRules:{sendDocument:true,awaitBrokerOk:false}}),
  }));
  const bytes=Uint8Array.from(atob(data.pdf),c=>c.charCodeAt(0));
  return {...data,stops,pdf:new Blob([bytes],{type:'application/pdf'})};
}

// The real session has just two uses: reading the owner's detached training
// copy and sending a test event. The trip and file controls get a local client.
export default function DemoOfficeTrip({api,dialog,reset,samples,sending,onBusy}) {
  const [copy,setCopy]=useState(null);
  const [error,setError]=useState(false);
  useEffect(()=>{
    let current=true;
    dialog.current.scrollTop=0;
    (async()=>{
      try {
        const {data,error}=await api.rpc('rr_my_demo_ratecon',{p_with_pdf:true});
        if (error) throw error;
        if (current) setCopy(trainingCopy(data));
      } catch {if (current) setError(true);}
    })();
    return ()=>{current=false;};
  },[api,dialog]);
  async function sendPart(body) {
    try {
      const {data,error}=await api.functions.invoke('rr-demo-mail',{body,timeout:65000});
      if (!error && ['accepted','review','failed'].includes(data?.status)) return data;
      if ([400,401,403,409,413,415,429].includes(error?.context?.status)) return {status:'failed'};
    } catch { /* A dropped response cannot establish that Outlook refused it. */ }
    return {status:'review'};
  }
  if (!copy) return <main className={css.body}>
    <p role="status">{error?'Test rate con unavailable. Close the demo and try again.':'Opening your test rate con…'}</p>
    <button type="button" className={css.alt} onClick={reset}>Back to demo</button>
  </main>;
  return <OfficeRun {...{copy,dialog,reset,samples,sending,onBusy,sendPart}}/>;
}

function OfficeRun({copy,dialog,reset,samples,sending,onBusy,sendPart}) {
  const [index,setIndex]=useState(-1);
  const [first,setFirst]=useState(0);
  const [confirm,setConfirm]=useState(false);
  const [error,setError]=useState('');
  const [checkedInAt,setArrival]=useState(null);
  const [handledAt,setLoaded]=useState(null);
  const [lastArrival,setLastArrival]=useState(null);
  const [preview,setPreview]=useState(false);
  const lock=useRef(false);
  const [load]=useState(()=>({id:'demo-office-load',load_number:copy.number,broker_name:copy.broker}));
  const [client]=useState(()=>createDemoPickup({
    loadId:load.id,loadNumber:copy.number,stopKey:copy.stops[0].key,
    onLoaded:setLoaded,onComplete:()=>setIndex(1),sendPart,onBusy,
  }));
  useEffect(()=>{if (dialog.current) dialog.current.scrollTop=0;},[index,dialog,checkedInAt]);
  async function checkIn() {
    if (lock.current || checkedInAt) return;
    lock.current=true;setError('');onBusy(true);
    const result=await sendPart({event:'arrival',stop:0,part:1,parts:1,files:[]});
    if (result.status==='accepted') setArrival(new Date().toISOString());
    else if (result.status==='failed') {setError('Check-in email was not accepted. Try again.');lock.current=false;}
    else setError('Send status unknown. Check Narta’s Sent folder before starting another test.');
    onBusy(false);
  }
  const stop=copy.stops[index];
  const route=<ol className={css.route+' '+css.itinerary} aria-label="Test route">
    {copy.stops.map((s,i)=>{
      const past=i>=first && i<index;
      return <li key={s.key} data-past={past||undefined}>
        <span aria-hidden="true">{past?'✓':i||'P'}</span>
        <div><small>{i?'Delivery '+i:'Pickup'}{i<first?' · Skipped':''}</small>
          <strong>{s.place}</strong><small>{s.address}</small><small>{s.schedule}</small></div>
      </li>;
    })}
  </ol>;
  const pdf=<button type="button" className={css.alt} onClick={()=>setPreview(true)}>View test rate con</button>;
  return <PortalSession.Provider value={client}>
    <main className={css.body}>
      {index<0 ? <>
        <section className={css.intro}>
          <small className={css.eyebrow}>[TEST] · LOAD #{copy.number}</small>
          <h2>{copy.broker}</h2>
          <p>1 pickup · 5 deliveries · {(copy.grossCents/100).toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0})}</p>
          <p className={css.notice}>Test emails go only to <strong>{pickupOffice}</strong> With sample files, you’ll send 6 check-ins and 6 document emails.</p>
        </section>
        <button type="button" className={css.start} onClick={()=>setIndex(0)}>Start test load</button>
        {pdf}
        <details className={css.info}><summary>Start at a delivery</summary>
          {copy.stops.slice(1).map((s,i)=><button type="button" className={css.alt} key={s.key} onClick={()=>{setFirst(i+1);setIndex(i+1);}}>{i+1} · {s.place}</button>)}
        </details>
        <section className={css.intro}>
          <strong>{copy.commodity} · {copy.equipment}</strong>
          <p>{copy.miles.toLocaleString('en-US')} mi · {copy.weight.toLocaleString('en-US')} lb</p>
          <p>BOL #{copy.bol}</p>
          {route}
        </section>
        <small className={css.note}>Original appointment dates. Practice stops and files clear on exit. Emails stay in Outlook.</small>
      </> : index===6 ? <section className={css.intro}>
        <small className={css.success}>✓ {6-Math.max(1,first)} of 5 deliveries practiced</small>
        <h2>Demo complete</h2>
        <p>Outlook accepted the test emails for {pickupOffice}. Look for [TEST] and #{copy.number} in Hotmail.</p>
        {route}
      </section> : <>
        <header className={css.stop}>
          <small className={css.eyebrow}>#{copy.number} · {index?'DELIVERY '+index+' OF 5':'PICKUP'}</small>
          <h2>{stop.place}</h2>
          <p>{stop.address}</p><strong>{stop.schedule}</strong>
          {index===0 && <p>BOL <b>{copy.bol}</b></p>}
          {index>first && lastArrival!==index && <small className={css.success} role="status">✓ {index===1?'Pickup':'Delivery '+(index-1)} complete · Email accepted</small>}
        </header>
        {index===0 ? checkedInAt ?
          <PickupWizard client={client} load={load} label="Pickup" demoSamples={kind=>samples(kind,copy)}
            stop={{...stop,terminalProgress:{checkedInAt,handledAt}}}/> :
          <section className={css.arrive}>
            <h3>{confirm?'Test check-in':'Ready for pickup'}</h3>
            <p>{confirm?'This sends a [TEST] arrival email only to '+pickupOffice+'.':copy.instructions}</p>
            {error && <p role="alert">{error}</p>}
            {confirm ? <>
              <button type="button" disabled={sending || lock.current} className={css.start} onClick={checkIn}>{sending?'Sending…':'Check in & email Narta'}</button>
              <button type="button" className={css.alt} disabled={sending} onClick={()=>setConfirm(false)}>Back</button>
            </> : <button type="button" className={css.start} onClick={()=>setConfirm(true)}>Arrive at shipper</button>}
          </section>
          : <DemoDelivery key={stop.key} load={load} stop={stop} arrived={lastArrival===index} onArrive={()=>setLastArrival(index)}
              sendPart={sendPart} onBusy={onBusy} onComplete={()=>setIndex(index+1)}/>}
        <details className={css.info}><summary>Route &amp; rate con</summary>{pdf}{route}</details>
      </>}
      <button type="button" className={index===6?css.start:css.reset} disabled={sending} onClick={reset}>{index<0?'Back to demo':'Reset demo'}</button>
      {preview && <FiledOriginalPreview name={'TEST-Rate-Con-'+copy.number+'.pdf'} blob={copy.pdf} close={()=>setPreview(false)}/>}
    </main>
  </PortalSession.Provider>;
}
