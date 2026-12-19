'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {addLoadSupplement} from './loadSupplement.js';
import css from './step3.module.css';

const sources=[
  {id:'camera',category:'photo',label:'Take photo'},
  {id:'photos',category:'photo',label:'Photo library'},
  {id:'pod',category:'pod',label:'Add POD'},
  {id:'document',category:'document',label:'Add document'},
];
const names={photo:'Photo',pod:'POD',document:'Document'};
const statusText={
  return:'Invoice on hold until the product return is resolved.',
  held:'Invoice on hold. Check the load with dispatch.',
  invoiced:'Already invoiced. Added files stay on this load.',
  processing:'Invoice processing. Check with dispatch about changes.',
  off:'Automatic invoicing is off.',
  unavailable:'Invoice timing unconfirmed. Check with dispatch if needed.',
};

function invoiceLabel(clock){
  if(!clock)return 'Checking invoice timing…';
  if(clock.state==='waiting'||clock.state==='queued'){
    const due=Date.parse(clock.due);
    if(!Number.isFinite(due))return statusText.unavailable;
    const when=new Date(due).toLocaleString('en-US',{
      month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short',
    });
    return 'Invoice eligible after '+when+' if checks pass. Adding files restarts the one-hour wait.';
  }
  return statusText[clock.state]||statusText.unavailable;
}

export default function LoadSupplements({client,load,onSaved}){
  return <SupplementForm key={load.id} client={client} load={load} onSaved={onSaved}/>;
}

function SupplementForm({client,load,onSaved}){
  const inputs=useRef({});
  const lock=useRef(false),sequence=useRef(0),dirty=useRef(false);
  const [pending,setPending]=useState([]);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [clock,setClock]=useState(null);
  const checkClock=useCallback(async (adding=false)=>{
    const token=++sequence.current;
    let timer;
    try{
      const result=await Promise.race([
        (client.networkClient||client).rpc('rr_load_invoice_clock',{p_load_id:load.id,p_adding:adding}),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(null),4000);}),
      ]);
      if(token===sequence.current)setClock(result?.data&&!result.error?result.data:{state:'unavailable'});
    }catch{
      if(token===sequence.current)setClock({state:'unavailable'});
    }finally{clearTimeout(timer);}
  },[client,load.id]);
  useEffect(()=>{
    void checkClock();
    const refresh=event=>{if(event.detail?.loadId===load.id)void checkClock();};
    window.addEventListener('myload:billing-change',refresh);
    return ()=>{sequence.current++;window.removeEventListener('myload:billing-change',refresh);};
  },[checkClock,load.id]);

  function select(category,input){
    if(!input.files?.length||lock.current)return;
    const next=Array.from(input.files,file=>({category,file}));
    input.value='';
    setPending(items=>[...items,...next]);
    setError('');
    setMessage('');
    void checkClock(true);
  }
  function refreshFiles(){
    if(dirty.current){
      dirty.current=false;
      onSaved?.();
    }
  }
  function remove(index){
    if(lock.current)return;
    const rest=pending.filter((_,i)=>i!==index);
    setPending(rest);
    setError('');
    setMessage('');
    if(!rest.length)refreshFiles();
  }
  async function save(){
    if(lock.current||!pending.length)return;
    lock.current=true;
    setSaving(true);
    setError('');
    let saved=0,partial='';
    try{
      setMessage('Preparing upload… Keep this screen open.');
      await checkClock(true);
      for(const {category,file} of pending){
        setMessage('Saving '+(saved+1)+' of '+pending.length+'… Keep this screen open.');
        await addLoadSupplement(client,load.id,category,file,(done,total)=>{
          dirty.current=true;
          partial=done<total?done+' of '+total+' parts saved for '+file.name+'.':'';
          if(partial)setMessage(partial+' Keep this screen open.');
        });
        dirty.current=true;
        saved++;
      }
      setMessage('Saved to load #'+load.load_number+'.');
    }catch(e){
      setMessage(partial?partial+' Retry the remaining parts before invoicing. Removing the selection keeps saved parts on the load.':saved?saved+' saved.':'');
      setError(e?.message||'Upload unconfirmed. Retry the selected file.');
    }finally{
      setPending(pending.slice(saved));
      lock.current=false;
      setSaving(false);
      void checkClock();
      if(saved===pending.length)refreshFiles();
    }
  }
  return <section className={css.uploadControl} aria-label="Add files to this load" data-operator-update-pending={saving||pending.length>0?'true':undefined}>
    <div className={css.form}>
      <strong>Add more · #{load.load_number}</strong>
      <small role="status">{invoiceLabel(clock)}</small>
      {sources.map(({id,category})=><input key={id} ref={el=>{inputs.current[id]=el;}}
        type="file" hidden multiple={id!=='camera'} capture={id==='camera'?'environment':undefined}
        accept={category==='photo'?'image/*':'image/*,application/pdf,.pdf'}
        onChange={event=>select(category,event.currentTarget)}/>)}
      <div className={css.podSources}>
        {sources.map(({id,label})=><button type="button" key={id} disabled={saving}
          onClick={()=>inputs.current[id].click()}>{label}</button>)}
      </div>
      {pending.some(({category,file})=>['pod','document'].includes(category)&&!(/\.pdf$/i.test(file.name)||file.type==='application/pdf'))&&
        <small>Document images are saved as an office photo and a PDF for billing. Large or HEIC images are resized or converted.</small>}
      {pending.length>0&&<>
        <button className={css.primary} type="button" disabled={saving} onClick={save}>
          {saving?'Saving…':error?'Retry remaining files':'Save to load ('+pending.length+')'}
        </button>
        <div className={css.podSelection}>
          {pending.map(({file,category},i)=><div key={i} style={{display:'flex',gap:8,alignItems:'center',justifyContent:'space-between'}}>
            <small>{names[category]} · {file.name}</small>
            <button type="button" disabled={saving} aria-label={'Remove '+file.name} onClick={()=>remove(i)}>Remove</button>
          </div>)}
        </div>
      </>}
      {message&&<small role="status">{message}</small>}
      {error&&<p role="alert">{error}</p>}
      <small>Extra files stay with the office. Use Return product to notify the broker.</small>
    </div>
  </section>;
}

