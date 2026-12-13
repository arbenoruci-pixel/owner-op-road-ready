'use client';
import React,{useEffect,useState} from 'react';
import s from './brokerRequirementsReview.module.css';

// Advisory instructions use separate read-only records. They do not mutate
// load steps, stop identity, appointment, completion or the logbook.
export default function DriverBrokerRequirements({client,loadId,phase,refreshKey}){
  const [state,setState]=useState({loadId:null,items:[]});
  useEffect(()=>{
    let live=true,working=false;
    async function refresh(){
      if(!live||working||document.visibilityState==='hidden')return;
      working=true;
      try{
        const {data,error}=await client.rpc('rr_broker_driver_requirements_for_load',{p_load_id:loadId});
        if(live&&!error&&Array.isArray(data))setState({loadId,items:data});
      }catch{/* Keep existing verified requirements during temporary outages. */}
      finally{working=false;}
    }
    setState({loadId,items:[]});void refresh();
    const timer=setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('online',refresh);
    return()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('online',refresh);};
  },[client,loadId,refreshKey]);
  const items=state.loadId===loadId?state.items.filter(item=>item.phase===phase):[];
  if(!items.length)return null;
  return <section className={s.review} aria-label="New broker requirements">
    <strong>New broker requirements</strong>
    {items.map(item=><div className={s.clause} key={item.id}><p>{item.action}</p></div>)}
    <small>Verify against the current shipment instructions. Contact dispatch if anything conflicts.</small>
  </section>;
}
