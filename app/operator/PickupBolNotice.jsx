'use client';

import React,{useEffect,useState} from 'react';
import ui from './pickupWizard.module.css';

const labels={pickup:'pickup address',delivery:'delivery address',shipper:'shipper',consignee:'receiver',
  load_number:'load number',po_number:'PO number',bol_number:'BOL number',commodity:'commodity',
  delivery_date:'delivery date',pallets_handwritten:'handwritten pallet count',weight_check:'weight units',
  weight:'weight',pallets:'pallet count',ship_date:'ship date',equipment:'equipment',document_type:'document type'};

export function bolNotice(items,rows) {
  const fields=new Set(),unverified=new Set();
  let reviewing=false,waiting=false,matched=0,flag=false;
  for(const {id,hash,pending} of items){
    const result=rows.find(r=>r.sha256===hash && (pending||r.documentId===id));
    if(!result){
      if(pending)waiting=true;
      else unverified.add('No check available');
      continue;
    }
    if(result.status==='review'){
      flag=true;
      for(const name of result.fields||[])if(Object.hasOwn(labels,name))fields.add(name);
    }else if(result.status==='pending'||result.status==='reading')reviewing=true;
    else if(result.status==='clear')matched++;
    else unverified.add(({missing_rate:'Rate confirmation missing',budget:'AI budget unavailable',unclear:'Unclear evidence'})[result.status]||'Check unavailable');
  }
  const lines=[];
  if(flag){
    const names=[...fields];
    const verify=names.length&&names.every(name=>name==='pallets_handwritten'||name==='weight_check');
    const title=verify?'Verify BOL details':'Possible BOL mismatch';
    lines.push(title+(names.length?' · '+names.map(name=>labels[name]).join(', '):'')+'. Check with dispatch before leaving.');
  }
  if(unverified.size)lines.push([...unverified].join(' · ')+'. Verify the originals manually.');
  if(waiting)lines.push('BOL check waits for sync.');
  if(reviewing)lines.push('Checking BOL against rate confirmation…');
  if(matched===items.length&&matched)lines.push('AI found no conflict in the fields it could compare.');
  return {lines,flag,refresh:waiting||reviewing};
}

// The server starts the check after upload. Refreshing this view can only
// read status. No model calls or document contents pass through this poll.
export default function PickupBolNotice({client,loadId,stopKey,docs,excluded,done}) {
  const key=JSON.stringify(docs.filter(d=>d.kind==='bol'&&!excluded.has(d.id)&&d.sha256)
    .map(d=>({id:d.serverId||d.id,hash:d.sha256,pending:!!(d.localOnly||d.pendingSync)})));
  const scope=JSON.stringify([loadId,stopKey,key]);
  const [result,setResult]=useState(null);
  useEffect(()=>{
    if(key==='[]')return;
    const items=JSON.parse(key);
    let closed=false,timer,active=false,attempt=0;
    const update=notice=>{if(!closed)setResult({client,scope,notice});};
    async function read(){
      if(closed||active||document.visibilityState==='hidden')return;
      clearTimeout(timer);
      if(!navigator.onLine){update({lines:['BOL check waits for connection.']});return;}
      active=true;
      try{
        const {data,error}=await client.rpc('rr_bol_rate_status',{p_load_id:loadId,p_stop_key:stopKey});
        if(closed)return;
        if(error||!Array.isArray(data))throw Error();
        if(!data.length&&done&&items.every(item=>!item.pending)){update(null);return;}
        const notice=bolNotice(items,data);
        if(notice.refresh && attempt<18)timer=setTimeout(read,attempt++<5?3500:9000);
        update(notice);
      }catch{
        update({lines:['BOL check unavailable. Verify the originals manually.']});
      }finally{active=false;}
    }
    const resume=()=>{attempt=0;void read();};
    timer=setTimeout(read,600);
    window.addEventListener('online',resume);
    document.addEventListener('visibilitychange',resume);
    return ()=>{closed=true;clearTimeout(timer);window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',resume);};
  },[client,loadId,stopKey,key,scope,done]);
  const notice=result?.scope===scope&&result.client===client?result.notice:null;
  if(!notice || (done&&!notice.flag&&!notice.refresh))return null;
  return notice.flag?<div className={ui.warn} role="alert">{notice.lines.join(' ')}</div>:
    <small role="status">{notice.lines.join(' ')}</small>;
}
