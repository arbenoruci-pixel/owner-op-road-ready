'use client';
import React,{useEffect,useState,useRef} from 'react';
import s from './brokerRequirementsReview.module.css';

export default function DriverBrokerRequirements({client,loadId,stopKey,phase,refreshKey}){
  const [state,setState]=useState({loadId:null,items:[]});
  const [error,setError]=useState(''),[busy,setBusy]=useState(null),[revision,setRevision]=useState(0);
  const pending=useRef(false);
  useEffect(()=>{
    let live=true,working=false;
    async function refresh(){
      if(!live||working||document.visibilityState==='hidden')return;
      working=true;
      try{
        const {data,error}=await client.rpc('rr_broker_driver_requirements_for_load',{p_load_id:loadId});
        if(live&&!error&&Array.isArray(data))setState({loadId,items:data});
      }catch{/* Existing verified instructions remain visible during temporary outages. */}
      finally{working=false;}
    }
    void refresh();
    const timer=setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('online',refresh);
    return()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('online',refresh);};
  },[client,loadId,refreshKey,revision]);
  async function confirm(item){
    if(pending.current||!item.canConfirm||item.driverConfirmedAt)return;
    pending.current=true;setBusy(item.id);setError('');
    try{
      const {data,error}=await client.rpc('rr_broker_driver_requirement_confirm',{p_id:item.id,p_load_id:loadId,p_stop_key:stopKey});
      if(error||data!==true)throw Error('Could not verify your confirmation. Check connection and try again.');
      setRevision(n=>n+1);
    }catch(e){setError(e.message);}finally{pending.current=false;setBusy(null);}
  }
  const items=state.loadId===loadId?state.items.filter(item=>item.phase===phase&&item.stopKey===stopKey):[];
  if(!items.length)return null;
  return <section className={s.review} aria-label="New broker requirements">
    <strong>New broker requirements</strong>
    {items.map(item=><div className={s.clause} key={item.id}><p>{item.action}</p>
      {item.driverConfirmedAt?<small>Driver reported completed</small>:item.canConfirm?<button type="button" disabled={Boolean(busy)} onClick={()=>void confirm(item)}>{busy===item.id?'Saving…':'Confirm done'}</button>:<small>Awaiting driver confirmation</small>}
    </div>)}
    {error&&<p role="alert">{error}</p>}
    <small>Confirm only work actually completed. This confirmation is separate from stop completion and document verification. Contact dispatch if anything conflicts.</small>
  </section>;
}
