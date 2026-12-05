'use client';
import React,{useEffect,useRef,useState} from 'react';
import {observeRecoveryDevice} from '../../../../lib/owner-op-cloud/recoveryAccess.js';

const messages={
  offline:'Lidhu me internet që të verifikohet ky telefon.',
  hidden:'Kthehu te kjo faqe që të verifikohet telefoni.',
  waiting_device:'Po pritet verifikimi i sesionit të këtij telefoni.',
  wrong_device:'Ky sesion nuk e ka logbook-un aktiv. Hape linkun në telefonin dhe në aplikacionin ku e mban logbook-un.',
  handoff:'Ky telefon është duke pranuar logbook-un. Hape statusin e sinkronizimit për të parë ecurinë.',
  route:'Hape përsëri linkun e korrigjimeve.',
};
const syncReasons=new Set(['handoff','records_pending','archive_pending','account_conflict']);
export function RecoveryReturnLink({reason}){
  const sync=syncReasons.has(reason);
  // Use the exact return URL even when the app router has cached an older
  // home URL containing a different log-review fragment.
  return <a href={sync?'/#saved-records':'/#review-log-gaps'}
    style={{color:'inherit',textDecoration:'underline',display:'inline-flex',alignItems:'center',minHeight:44}}>
    {sync?'Hape statusin e sinkronizimit':'Hape kontrollin e logbook-ut'}
  </a>;
}
export default function RecoveryDeviceGate({children}){
  const [accepted,setAccepted]=useState(false),[reason,setReason]=useState(null),[attempt,setAttempt]=useState(0);
  const retries=useRef(0),epoch=useRef(0);
  useEffect(()=>{
    let stopped=false,timer;
    const check=async()=>{
      const turn=++epoch.current;
      try{
        const result=await observeRecoveryDevice();
        if(stopped || turn!==epoch.current)return;
        setAccepted(!!result.lease);setReason(result.reason || null);
        if(result.reason==='waiting_device' && ++retries.current<=3)timer=setTimeout(()=>setAttempt(n=>n+1),3000);
      }catch{if(!stopped && turn===epoch.current){setAccepted(false);setReason('connection');}}
    };
    const foreground=()=>{if(document.visibilityState==='visible'){epoch.current++;retries.current=0;setAccepted(false);setAttempt(n=>n+1);}};
    const pause=()=>{epoch.current++;clearTimeout(timer);setAccepted(false);setReason(navigator.onLine?'hidden':'offline');};
    const visibility=()=>document.visibilityState==='visible'?foreground():pause();
    window.addEventListener('online',foreground);window.addEventListener('offline',pause);window.addEventListener('pageshow',foreground);
    window.addEventListener('pagehide',pause);document.addEventListener('visibilitychange',visibility);
    void check();
    return()=>{stopped=true;clearTimeout(timer);window.removeEventListener('online',foreground);window.removeEventListener('offline',pause);
      window.removeEventListener('pageshow',foreground);window.removeEventListener('pagehide',pause);document.removeEventListener('visibilitychange',visibility);};
  },[attempt]);
  if(accepted)return children;
  return <main style={{padding:24,fontFamily:'system-ui'}}><h1>Korrigjimet e logbook-ut</h1><p role="status">{reason?(messages[reason] || 'Verifikimi u ndërpre. Kontrollo internetin dhe provo përsëri.'):'Po verifikohet telefoni që e mban logbook-un…'}</p>
    {reason && <p><button onClick={()=>{retries.current=0;setAttempt(n=>n+1);}}>Provo përsëri</button>{' · '}<RecoveryReturnLink reason={reason}/></p>}</main>;
}
