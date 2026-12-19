'use client';

import {useEffect,useState} from 'react';

// Display only the authorized stop's operational recipients. Delivery is
// reported only from a submitted arrival snapshot, never from this preview.
export default function StopBrokerTeam({client,loadId,stop,event}){
  const [row,setRow]=useState(null);
  const stopKey=stop.key,notice=stop.brokerArrivalNotice;
  const key=JSON.stringify([loadId,stopKey,event,notice]);
  useEffect(()=>{
    let live=true,timer;
    const read=async(retry)=>{
      try{
        const {data,error}=await (client.networkClient||client).rpc('rr_stop_broker_team',{
          p_load_id:loadId,p_stop_key:stopKey,p_event:event
        });
        if(!live||error||!data)return;
        setRow({key,data});
        if(event==='arrival'&&notice==='queued'&&retry&&data.state==='preview')
          timer=setTimeout(()=>read(false),8000);
      }catch{/* Offline workflow stays available. */}
    };
    void read(true);
    return ()=>{live=false;clearTimeout(timer);};
  },[client,key,loadId,stopKey,event,notice]);
  if(row?.key!==key)return null;
  const {state,assigned,to=[],cc=[],threaded}=row.data;
  if(state==='missing')return <small role="alert">Broker email missing · Ask dispatch to verify the booking.</small>;
  if(state==='unsent')return <small>Arrival email not confirmed · Check with dispatch.</small>;
  if(state!=='submitted'&&threaded!==true)return <small>Reply All pending · Dispatch will be alerted if the thread can’t be verified.</small>;
  if(!assigned||!Array.isArray(to)||!Array.isArray(cc))return null;
  const team=[...new Set([assigned,...to,...cc])];
  return <small style={{display:'block',overflowWrap:'anywhere',lineHeight:1.45}}>
    <strong>{state==='submitted'?'Arrival submitted':event==='arrival'?'Arrival recipients':'Finish recipients'}</strong>
    {threaded?' · Reply all':' · Direct'}<br/>{team.join(' · ')}<br/>Office copy · nartaexpress@hotmail.com
  </small>;
}

