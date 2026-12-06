'use client';

import {useEffect,useRef,useState} from 'react';
import {PortalSession} from './PortalSession.jsx';
import PickupWizard from './PickupWizard.jsx';
import {createDemoPickup} from './demoPickup.js';
import DemoDelivery from './DemoDelivery.jsx';
import DemoOfficeTrip from './DemoOfficeTrip.jsx';
import css from './demoDriver.module.css';

const load={id:'demo-load-001',load_number:'DEMO-001',broker_name:'Demo Logistics'};
const pickup={key:'demo-pickup-1',kind:'pickup',number:1,place:'Demo Cold Storage',address:'Chicago, IL',
  reference:'PU-3105',zone:'America/Chicago',terminalRules:{sendDocument:true,awaitBrokerOk:false}};
const delivery={key:'demo-delivery-1',kind:'delivery',number:1,place:'Demo Market',address:'Milwaukee, WI',reference:'DL-1042'};

// These fixtures are generated on this device. They are clearly labelled even
// if previewed outside the simulated trip.
async function samples(kind,route) {
  const ref=route ? '[TEST] '+route.number : 'DEMO-001';
  if (kind==='bol') {
    const {PDFDocument,StandardFonts,rgb}=await import('pdf-lib');
    const pdf=await PDFDocument.create();
    const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
    const blue=rgb(.1,.28,.55);
    for (const n of [1,2]) {
      const page=pdf.addPage([510,560]);
      page.drawText('PRACTICE ONLY    /    '+ref,{x:35,y:503,size:13,font:bold,color:blue});
      page.drawText(n===1?'Bill of lading':'Packing list',{x:35,y:451,size:28,font:bold});
      const fields=route ? n===1 ? ['BOL number     '+route.bol,'Pickup     '+route.stops[0].place,
        'Load     '+route.commodity+'   /   '+route.weight+' lb','Delivery stops     5','Seal     SAMPLE-827'] :
        route.stops.slice(1).map((stop,i)=>(i+1)+'     '+stop.place) : n===1?['BOL number     DEMO-BOL-001','Pickup              Demo Cold Storage, Chicago, IL',
        'Delivery            Demo Market, Milwaukee, WI','Pickup ref.         PU-3105','Seal                  SAMPLE-827']:
        ['Demo shipment     8 pallets','Product                  Sample cartons','Seal                        SAMPLE-827'];
      fields.forEach((line,i)=>page.drawText(line.replace(/[^ -~]/g,' ').slice(0,50),{x:35,y:380-44*i,size:15}));
      page.drawText('Training document only     /     Page '+n+' of 2',{x:35,y:43,size:12,color:blue});
    }
    return [{category:'bol',file:new File([await pdf.save()],'Demo-BOL.pdf',{type:'application/pdf'})}];
  }
  return Promise.all(['cargo','seal'].map(async category=>{
    const canvas=document.createElement('canvas');
    canvas.width=768;canvas.height=500;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#132133';ctx.fillRect(0,0,768,500);
    ctx.fillStyle='#e1edff';ctx.font='bold 24px system-ui';
    ctx.fillText(ref+'     /     PRACTICE ONLY',40,52);
    if (category==='cargo') {
      for(let i=0;i<8;i++) {
        const x=82+i%4*155,y=115+Math.floor(i/4)*126;
        ctx.fillStyle='#d5a16c';ctx.fillRect(x,y,145,118);
        ctx.fillStyle='#f4c991';ctx.fillRect(x+58,y,27,118);
        ctx.fillStyle='#fffae4';ctx.fillRect(x+10,y+65,43,33);
      }
      ctx.fillStyle='#8d9db2';ctx.fillRect(66,372,634,18);
    } else {
      ctx.strokeStyle='#b7c8dd';ctx.lineWidth=15;ctx.beginPath();ctx.arc(384,213,98,0,Math.PI*2);ctx.stroke();
      ctx.fillStyle='#ce3c38';ctx.fillRect(244,226,280,144);
      ctx.fillStyle='#fff';ctx.font='bold 31px monospace';ctx.fillText('SAMPLE-827',290,309);
    }
    ctx.fillStyle='#b8d3ff';ctx.font='bold 25px system-ui';
    ctx.fillText(category==='cargo'?'Sample cargo':'Sample trailer seal',40,461);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.9));
    if (!blob) throw Error('Sample unavailable');
    return {category,file:new File([blob],'Demo-'+category+'.jpg',{type:'image/jpeg'})};
  }));
}

function Route({stage}) {
  return <ol className={css.route} aria-label="Demo route">
    {[pickup,delivery].map((stop,i)=>{
      const past=stage==='done' || (i===1 && stage==='deliveryOnly');
      return <li key={stop.key} data-past={past||undefined}>
        <span aria-hidden="true">{past?'✓':i+1}</span>
        <div><small>{i?'Delivery':'Pickup'}</small><strong>{stop.address}</strong></div>
        <b>{stop.reference}</b>
      </li>;
    })}
  </ol>;
}

function Trip({reset,dialog,openOffice}) {
  const [stage,setStage]=useState('intro');
  const [confirm,setConfirm]=useState(false);
  const [checkedInAt,setArrival]=useState(null);
  const [handledAt,setLoaded]=useState(null);
  const [receiver,setReceiver]=useState(false);
  const [picked,setPicked]=useState(0);
  const [delivered,setDelivered]=useState(0);
  const [client]=useState(()=>createDemoPickup({
    loadId:load.id,stopKey:pickup.key,loadNumber:load.load_number,
    onLoaded:setLoaded,onFiles:setPicked,onComplete:()=>setStage('delivery'),
  }));
  useEffect(()=>{if (dialog.current) dialog.current.scrollTop=0;},[stage,checkedInAt,dialog]);
  const stop=stage==='pickup'?pickup:delivery;
  return <PortalSession.Provider value={client}>
    <main className={css.body}>
      {stage==='intro' ? <>
        <section className={css.intro}>
          <small className={css.eyebrow}>LOAD #DEMO-001</small>
          <h2>Practice a load</h2>
          <p>Try the full trip or jump to delivery. Use sample documents or scan your own.</p>
          <Route stage={stage}/>
        </section>
        <button type="button" className={css.start} onClick={()=>setStage('pickup')}>Start demo load</button>
        <button type="button" className={css.alt} onClick={()=>setStage('delivery')}>Start at delivery</button>
        {openOffice && <button type="button" aria-label="Test Narta email" className={css.officeEntry} onClick={openOffice}>
          <span>Test Narta email</span><small>My rate con · 1 pickup · 5 deliveries</small>
        </button>}
        <small className={css.note}>Exiting or refreshing clears this practice load and its files.</small>
      </> : stage==='done' ? <>
        <section className={css.intro}>
          <small className={css.success}>✓ &nbsp; DELIVERY COMPLETE</small>
          <h2>Demo complete</h2>
          <p>{checkedInAt?'You practiced pickup and delivery.':'You practiced delivery.'} No email was sent.</p>
          <Route stage={checkedInAt?'done':'deliveryOnly'}/>
          <div className={css.counts}>
            <span>Pickup <b>{checkedInAt?picked+(picked===1?' file':' files'):'Skipped'}</b></span>
            <span>Delivery <b>{delivered} {delivered===1?'file':'files'}</b></span>
          </div>
        </section>
      </> : <>
        {stage==='delivery' && checkedInAt && <small className={css.success} role="status">✓ Pickup complete · Email simulated</small>}
        <header className={css.stop}>
          <small className={css.eyebrow}>#{load.load_number} &nbsp; / &nbsp; {stage==='pickup'?'PICKUP':'DELIVERY'}</small>
          <h2>{stop.place}</h2>
          <p>{stop.address} <b>{stop.reference}</b></p>
        </header>
        {stage==='pickup' ? checkedInAt ?
          <PickupWizard client={client} load={load} label="Pickup" demoSamples={samples}
            stop={{...pickup,terminalProgress:{checkedInAt,handledAt}}}/> :
          <section className={css.arrive}>
            <h3>{confirm?'Check in at the gate':'Ready for pickup'}</h3>
            <p>{confirm?'Have you checked in at Demo Cold Storage?':'Use your pickup number at the shipping office.'}</p>
            {confirm ? <div className={css.pair}>
              <button type="button" className={css.alt} onClick={()=>setConfirm(false)}>Back</button>
              <button type="button" className={css.start} onClick={()=>setArrival(new Date().toISOString())}>Confirm arrival</button>
            </div> : <button type="button" className={css.start} onClick={()=>setConfirm(true)}>Arrive at shipper</button>}
          </section> :
          <DemoDelivery load={load} stop={delivery} arrived={receiver} onArrive={()=>setReceiver(true)}
            onFiles={setDelivered} onComplete={()=>setStage('done')}/>}
      </>}
      {stage!=='intro' && <button type="button" className={stage==='done'?css.start:css.reset} onClick={reset}>Reset demo</button>}
    </main>
  </PortalSession.Provider>;
}

export default function DemoDriver({onExit,officeClient}) {
  const dialog=useRef(null);
  const [run,setRun]=useState(0);
  const [office,setOffice]=useState(false);
  const [sending,setSending]=useState(false);
  function reset(){setOffice(false);setRun(n=>n+1);}
  useEffect(()=>{
    const panel=dialog.current;
    panel.showModal();
    return ()=>panel.close();
  },[]);
  return <dialog data-demo-driver="" data-operator-update-pending="true" className={css.demo} aria-label="Training Demo" ref={dialog}
    onCancel={event=>{if (event.target===dialog.current){event.preventDefault();if (!sending) onExit();}}}>
    <header className={css.top}>
      <div><strong>Training Demo</strong><small>{office?"[TEST] · Narta email only":"Practice only · No live emails"}</small></div>
      <button type="button" disabled={sending} onClick={onExit}>Exit demo</button>
    </header>
    {office && officeClient ?
      <DemoOfficeTrip api={officeClient} dialog={dialog} samples={samples} reset={reset} sending={sending} onBusy={setSending}/> :
      <Trip key={run} reset={reset} dialog={dialog} openOffice={officeClient ? ()=>setOffice(true) : null}/>}
  </dialog>;
}
