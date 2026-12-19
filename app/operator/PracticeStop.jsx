'use client';

import {useEffect,useRef,useState} from 'react';
import HandlingActions from './HandlingActions.jsx';
import DeliveryLumper from './DeliveryLumper.jsx';
import {deliveryLumperReady} from './deliveryLumper.js';
import {DocumentCard,FileGallery,FileSources,PickupActions} from './WizardDocuments.jsx';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {prepareWizardFiles} from './pickupBol.js';
import {stopArrivalTime} from './stopGuide.js';
import {samplePod} from './DemoDelivery.jsx';
import ui from './pickupWizard.module.css';
import filesUI from './pickupWizardFiles.module.css';
import driver from './driverActions.module.css';
import css from './demoDriver.module.css';

// No client, stop queue, draft scope or send callback crosses into practice.
export function PracticeScanner({purpose='pod',onFile,close}) {
  const [Scanner,setScanner]=useState(null);
  const [failed,setFailed]=useState(false);
  const picker=useRef(null);
  useEffect(()=>{
    let active=true;
    import('roadready-pod-scanner').then(({default:component})=>{
      if (!component) throw Error();
      if (active) setScanner(()=>component);
    }).catch(()=>{if(active) setFailed(true);});
    return ()=>{active=false;};
  },[]);
  function save(file,more=false) {
    onFile(file);
    if(!more) close();
  }
  return <>
    {Scanner ? <Scanner training continuousBol purpose={purpose} loadLabel="DEMO-001 · Practice only"
      onCancel={close} onChooseFile={()=>picker.current?.click()} onUpload={save}/> :
      <div className={css.info} role="status">
        {failed?'Scanner unavailable. Reopen the demo to retry.':'Opening scanner…'}
        <button type="button" onClick={close}>Cancel</button>
      </div>}
    <input hidden ref={picker} type="file" accept="image/*,application/pdf,.pdf"
      onChange={e=>{const file=e.target.files?.[0];if(file?.size) save(file);}}/>
  </>;
}

export default function PracticeStop({load,stop,samples,onComplete}) {
  const pickup=stop.kind==='pickup';
  const kind=pickup?'bol':'pod';
  const [arrived,setArrived]=useState(null);
  const [checkedIn,setCheckedIn]=useState(null);
  const [handled,setHandled]=useState(null);
  const [scanning,setScanning]=useState(false);
  const [preview,setPreview]=useState(null);
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [docs,setDocs]=useState([]);
  const [excluded,setExcluded]=useState(new Set());
  const [form,setForm]=useState({payer:'',amount:'',file:null});
  const [savedReceipt,setSavedReceipt]=useState(false);
  const picker=useRef(null);
  const selected=docs.filter(d=>!excluded.has(d.id));
  const hasPaper=selected.some(d=>d.kind===kind);
  const blocked=busy||scanning||Boolean(preview);
  const ready=hasPaper && (pickup||deliveryLumperReady(form)) && !blocked;
  const scan=()=>setScanning(true);
  const now=()=>new Date().toISOString();
  function add(files,category) {
    const additions=files.map(file=>({id:crypto.randomUUID(),kind:category,file,file_name:file.name,mime_type:file.type}));
    setDocs(old=>[...old,...additions]);
    setProblem('');
  }
  async function choose(files,category) {
    setBusy(true);
    try {
      const pages=[];
      let skipped=0;
      for(const file of files){
        try {pages.push(...await prepareWizardFiles(file));}
        catch(error){if(category!=='cargo')throw error;skipped++;}
      }
      if(pages.length)add(pages,category);
      if(skipped)setProblem(skipped+(skipped===1?' photo':' photos')+' could not be opened. Try selecting those again.');
    } catch {setProblem('Choose a readable PDF or photo.');}
    finally {setBusy(false);}
  }
  async function sample() {
    setBusy(true);
    try {
      add(pickup?(await samples('bol')).map(row=>row.file):[await samplePod(load,stop,false)],kind);
    } catch {setProblem('Could not create the sample. Try again.');}
    finally {setBusy(false);}
  }
  function toggle(id) {
    setExcluded(old=>{
      const next=new Set(old);
      if(next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function gallery(category) {
    const rows=docs.filter(d=>d.kind===category);
    return <FileGallery compact kind={category==='cargo'?'photo':category} docs={rows}
      excluded={excluded} onToggle={toggle} disabled={blocked} onPreview={doc=>setPreview(doc.file)}
      onSample={category===kind&&!rows.length?sample:null}/>;
  }
  function update(patch) {
    setSavedReceipt(false);
    setForm(old=>({...old,...patch}));
  }
  const lumper={form,status:'ready',update,select:file=>{if(file?.size) update({file});},saveEarly:()=>setSavedReceipt(true)};
  return <>
    {!arrived ? <>
      <button type="button" className={css.alt} onClick={()=>setArrived(now())}>Arrived · Waiting to check in</button>
      <button type="button" className={css.start} onClick={()=>{const at=now();setArrived(at);setCheckedIn(at);}}>Arrived &amp; checked in</button>
    </> : <section className={ui.wizard+' '+driver.panel} data-driver-paperwork="" data-simple-stop="true"
      data-pickup-wizard={pickup?(handled?2:1):undefined} data-delivery-wizard={pickup?undefined:(handled?2:1)}>
      {!checkedIn ? <>
        <small className={driver.time}>✓ Arrived <span>{stopArrivalTime(arrived,stop.zone)}</span></small>
        <button type="button" className={css.start} onClick={()=>setCheckedIn(now())}>Confirm check-in</button>
      </> : !handled ? <>
        <div className={driver.phase}>
          <h4>{pickup?'Loading':'Unloading'}</h4>
          <small className={driver.time}>✓ Checked in <span>{stopArrivalTime(checkedIn,stop.zone)}</span></small>
        </div>
        <HandlingActions pickup={pickup} blocked={blocked} onHandled={open=>{setHandled(now());if(open) scan();}}/>
      </> : <>
        <small className={driver.time}>✓ {pickup?'Loaded':'Unloaded'} <span>{stopArrivalTime(handled,stop.zone)}</span></small>
        {!hasPaper && <strong>{pickup?'Waiting for BOL':'Waiting for signed POD'}</strong>}
        {!pickup&&!hasPaper&&<div className={driver.scan}>
          <button type="button" className={ui.primary} disabled={blocked} onClick={scan}>Scan signed POD</button>
        </div>}
        <div className={filesUI.files}>
          {pickup ? <>
            <PickupActions picker={picker} scan={scan} choose={choose} disabled={blocked}/>
            {gallery('bol')}{gallery('cargo')}
          </> : <DocumentCard category="pod" required>
            <FileSources compact category="pod" picker={picker} choose={choose} disabled={blocked} scan={hasPaper?scan:null}/>
            {gallery('pod')}
          </DocumentCard>}
          {busy&&<small role="status">Preparing files…</small>}
          {problem&&<small role="alert">{problem}</small>}
        </div>
        {!pickup&&<DeliveryLumper model={lumper} disabled={blocked}/>}
        {savedReceipt&&form.payer==='carrier'&&<small role="status">Receipt saved in this demo only.</small>}
        <div className={driver.finish}>
          <button type="button" className={ui.primary} data-primary-stop-action="" disabled={!ready}
            onClick={()=>{if(ready) onComplete(selected.length+Number(form.payer==='carrier'));}}>Finish &amp; send</button>
        </div>
        <small className={css.note}>Simulated only · No upload or email</small>
      </>}
    </section>}
    <details className={css.info}><summary>Driver instructions (1)</summary>
      <p>{pickup?'Show pickup reference PU-3105 at the shipping office.':'Scan all signed POD pages before leaving Demo Market.'}</p>
    </details>
    {scanning&&<PracticeScanner purpose={kind} onFile={file=>add([file],kind)} close={()=>setScanning(false)}/>}
    {preview&&<FiledOriginalPreview blob={preview} name={preview.name} close={()=>setPreview(null)}/>}
  </>;
}
