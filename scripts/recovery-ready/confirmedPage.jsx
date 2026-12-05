function ConfirmedCorrections() {
  const [status,setStatus]=useState({text:'Po hapet logbook-u i këtij telefoni…',busy:true});
  const retryRef=useRef(null);
  useEffect(()=>{
    const flow=confirmedRecoveryFlow({
      host:window,page:document,
      readBook:async()=>(await getOwnerOpDb()?.app_snapshots.get(APP_STATE_KEY))?.state,
      check:checkConfirmedDutyDelivery,show:setStatus,navigate:path=>window.location.replace(path),
    });
    retryRef.current=flow.retry;
    void flow.retry();
    return ()=>{flow.stop();retryRef.current=null;};
  },[]);
  return <main lang="sq" style={{minHeight:'100dvh',background:'#061321',color:'#edf5ff',
    padding:'max(32px, env(safe-area-inset-top)) 24px',fontFamily:'system-ui',boxSizing:'border-box'}}>
    <h1 style={{fontSize:26,color:'inherit'}}>Korrigjimet e logbook-ut</h1>
    <p role="status" style={{lineHeight:1.6}}>{status.text}</p>
    {(!status.busy || status.open) && <div style={{display:'flex',flexWrap:'wrap',gap:20,alignItems:'center'}}>
      {!status.busy && !status.done && <button type="button" onClick={()=>retryRef.current?.()}
        style={{minHeight:44,padding:'12px 20px',background:'#235b9a',color:'#fff',border:0,borderRadius:12}}>
        Provo përsëri
      </button>}
      <a href={status.review?'/#review-log-gaps':'/'} style={{color:'#8fcaff',display:'inline-flex',alignItems:'center',minHeight:44}}>
        Hape logbook-un
      </a>
    </div>}
  </main>;
}

export default function AuthorizedLogbookRecoveryPage() {
  const [confirmed,setConfirmed]=useState(null);
  useEffect(()=>{
    const readMode=()=>setConfirmed(window.location.hash==='#confirmed-duty');
    readMode();
    window.addEventListener('hashchange',readMode);
    return ()=>window.removeEventListener('hashchange',readMode);
  },[]);
  if(confirmed===null) return null;
  return confirmed
    ? <AuthGate key="confirmed" DeviceGate={RecoveryDeviceGate}><ConfirmedCorrections/></AuthGate>
    : <AuthGate key="original"><Recovery/></AuthGate>;
}
