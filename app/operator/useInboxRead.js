'use client';
import {useEffect,useState} from 'react';
import {isAccessDenied,readDeadline} from './operatorRead.js';

// Office refreshes have their own clock. A driver's local cache publishing a
// route must never start a new company-wide scan. Superseded reads are aborted.
export function useInboxRead(queue,reader,deps,{enabled=true,keep=true,timeoutMs=30000}={}){
  const [state,setState]=useState(null);
  useEffect(()=>{
    if(!enabled)return;
    const controller=new AbortController();
    const {signal}=controller;
    const previous=old=>keep&&old?.queue===queue?old.value:null;
    setState(old=>({queue,value:previous(old),pending:true}));
    // Coalesce bursts from foreground, online, and the refresh button.
    const timer=setTimeout(async()=>{
      try{
        const value=await readDeadline(reader(signal),timeoutMs);
        if(!signal.aborted)setState({queue,value});
      }catch(error){
        if(signal.aborted)return;
        controller.abort();
        setState(old=>({queue,value:isAccessDenied(error)?null:previous(old),error:true}));
      }
    },120);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[queue,enabled,keep,timeoutMs,...deps]);
  return state?.queue===queue?state:{value:null,pending:enabled};
}
