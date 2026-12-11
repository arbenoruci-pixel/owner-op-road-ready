'use client';

import {useEffect,useMemo,useRef,useState} from 'react';
import {operatorOfflineStore} from './operatorOfflineData.js';
import {chooseOperatorWorkspace} from './operatorWorkspaceSelection.js';
import {appointment} from './portalData.js';
import css from './savedOperator.module.css';

const savedTime=value=>value?new Date(value).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Not saved';
const amount=value=>Number.isSafeInteger(Number(value)) && value!==null && value!==undefined && value!==''
  ? new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(value)/100):'Pending';
const text=value=>typeof value==='string'||typeof value==='number'?String(value):'';
const fieldName=value=>String(value).replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());

function Pair({name,value}){return value!==undefined&&value!==null&&value!==''?<div><dt>{name}</dt><dd>{text(value)}</dd></div>:null;}

function SavedOriginal({file,close}) {
  const dialog=useRef(null);
  const [url,setUrl]=useState('');
  useEffect(()=>{const next=URL.createObjectURL(file.blob);setUrl(next);return()=>URL.revokeObjectURL(next);},[file]);
  useEffect(()=>{const node=dialog.current;node.showModal();return()=>node.close();},[]);
  const name=file.document.file_name||file.document.title||'Saved document';
  return <dialog ref={dialog} className={css.viewer} aria-label="Saved document" onCancel={e=>{e.preventDefault();close();}}>
    <div><header><strong>{name}</strong><button type="button" onClick={close}>Close</button></header>
      {url&&(file.blob.type.startsWith('image/')?<img src={url} alt={name}/>:<iframe src={url} title={name}/>)}
      <footer>{url&&<a href={url} download={name}>Save a copy</a>}</footer>
    </div>
  </dialog>;
}

function SavedStop({stop}) {
  return <section className={css.stop}>
    <h3>{stop.kind==='pickup'?'Pickup':'Delivery'}{stop.number>1?' '+stop.number:''}{stop.doneAt?' · Completed':''}</h3>
    {stop.place&&<strong>{stop.place}</strong>}
    <p>{stop.address||'Address not saved'}</p>
    <p>{stop.schedule||appointment(stop.at,stop.zone)}</p>
    <dl className={css.pairs}><Pair name="Reference" value={stop.reference}/><Pair name="Phone" value={stop.phone||stop.contactPhone}/></dl>
    {stop.note&&<p>{stop.note}</p>}
    {stop.instructions&&<p>{Array.isArray(stop.instructions)?stop.instructions.map(text).join('\n'):text(stop.instructions)}</p>}
    {stop.address&&<a target="_blank" rel="noreferrer" href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(stop.address)}>Open Maps</a>}
  </section>;
}

export default function SavedOperatorWorkspace({membership,initialOperatorId,onSelectOperator,onRetry,onSignOut,checking=false}) {
  const [selection,setSelection]=useState(()=>({userId:membership.userId,operatorId:chooseOperatorWorkspace(membership,{requestedId:initialOperatorId})}));
  const [restoredUser,setRestoredUser]=useState('');
  const manualSelection=useRef(null),selectCallback=useRef(onSelectOperator);
  selectCallback.current=onSelectOperator;
  const selectionReady=restoredUser===membership.userId;
  const [tab,setTab]=useState('load');
  const [state,setState]=useState({scope:null,snapshots:[],files:[],loading:true,error:''});
  const [opened,setOpened]=useState(null),[fileBusy,setFileBusy]=useState(''),[fileError,setFileError]=useState('');
  const selected=selection.userId===membership.userId?selection.operatorId:'';
  const operator=membership.operators.find(o=>o.id===selected);
  const scope=useMemo(()=>({userId:membership.userId,operatorId:operator?.id}),[membership.userId,operator?.id]);
  const viewKey=JSON.stringify([scope.userId,scope.operatorId]);
  const activeScope=useRef(scope),fileRequest=useRef(0);
  activeScope.current=scope;
  useEffect(()=>()=>{activeScope.current=null;fileRequest.current++;},[]);
  useEffect(()=>{
    let current=true;
    setRestoredUser('');
    const restore=preferences=>{
      if(!current)return;
      const manual=manualSelection.current?.userId===membership.userId?manualSelection.current.operatorId:'';
      const next=chooseOperatorWorkspace(membership,{...preferences,requestedId:manual||initialOperatorId,preferSaved:true});
      setSelection({userId:membership.userId,operatorId:next});setRestoredUser(membership.userId);
      if(next&&!initialOperatorId)selectCallback.current?.(next);
    };
    operatorOfflineStore.readWorkspacePreferences(membership.userId).then(restore).catch(()=>restore({}));
    return()=>{current=false;};
  },[membership,initialOperatorId]);
  useEffect(()=>{
    if(selectionReady&&scope.operatorId)void operatorOfflineStore.saveWorkspaceSelection(scope).catch(()=>{});
  },[scope,selectionReady]);
  useEffect(()=>{
    let current=true;fileRequest.current++;setFileBusy('');setOpened(null);setFileError('');
    if(!selectionReady||!scope.operatorId){setState({scope:null,snapshots:[],files:[],loading:!selectionReady,error:''});return;}
    setState({scope:null,snapshots:[],files:[],loading:true,error:''});
    Promise.all([operatorOfflineStore.readSnapshots(scope),operatorOfflineStore.listOriginals(scope)]).then(([snapshots,files])=>{
      if(current)setState({scope:viewKey,snapshots,files,loading:false,error:''});
    }).catch(error=>{if(current)setState({scope:viewKey,snapshots:[],files:[],loading:false,error:error.message||'Saved information could not open. Try again.'});});
    return()=>{current=false;};
  },[scope,viewKey,selectionReady]);
  const loading=!selectionReady||state.loading;
  const data=selectionReady&&state.scope===viewKey?state.snapshots:[];
  const snapshots=Object.fromEntries(data.map(row=>[row.kind,row]));
  const files=selectionReady&&state.scope===viewKey?state.files:[];
  const loads=snapshots.loads?.value?.loads||[];
  const pay=snapshots.pay?.value;
  const truck=snapshots.truck?.value;
  const wallet=snapshots.wallet?.value;
  const lastSaved=data.length?Math.max(...data.map(row=>row.savedAt||0)):membership.verifiedAt;
  const fileKey=row=>row.namespace+':'+row.document.id;
  async function openFile(row) {
    const captured=scope;
    const request=++fileRequest.current;
    const current=()=>request===fileRequest.current&&activeScope.current?.userId===captured.userId&&activeScope.current?.operatorId===captured.operatorId;
    setFileBusy(fileKey(row));setFileError('');
    try{
      const file=await operatorOfflineStore.readOriginal(captured,row.document.id,{namespace:row.namespace});
      if(!current())return;
      if(!file)throw Error('This file is not saved on this phone. Reconnect and open it once to keep an offline copy.');
      setOpened({...file,scope:viewKey});
    }catch(error){if(current())setFileError(error.message);}finally{if(current())setFileBusy('');}
  }
  const fileList=list=><div className={css.files}>{list.map(row=><article key={fileKey(row)}>
    <strong>{row.document.file_name||row.document.title||'Document'}</strong>
    <small>Saved on this phone · {savedTime(row.savedAt)}</small>
    <button type="button" disabled={Boolean(fileBusy)} onClick={()=>openFile(row)}>{fileBusy===fileKey(row)?'Opening…':'Open saved file'}</button>
  </article>)}</div>;
  return <section className={css.shell} data-operator-saved-workspace>
    <header className={css.header}><div><h1>MyLoad</h1><small>{operator?.driver_name} · {operator?.company_name}</small></div><button type="button" onClick={onSignOut}>Sign out</button></header>
    <aside className={css.banner} role="status"><strong>Saved information</strong>
      <small>{checking?'Checking your connection.':'Updates and sending need a connection.'} Showing the last information saved on this phone.</small>
      <small>Last saved {savedTime(lastSaved)}</small><button type="button" disabled={checking} onClick={onRetry}>{checking?'Connecting…':'Reconnect & refresh'}</button>
    </aside>
    {membership.operators.length>1&&<label className={css.workspace}>Workspace<select value={operator?.id||''} onChange={e=>{const next=e.target.value;manualSelection.current={userId:membership.userId,operatorId:next};setSelection(manualSelection.current);setRestoredUser(membership.userId);setTab('load');selectCallback.current?.(next);}}>{!operator&&<option value="">Choose a workspace</option>}{membership.operators.map(o=><option key={o.id} value={o.id}>{o.company_name} · {o.driver_name}</option>)}</select></label>}
    {loading&&<p role="status">Opening saved information…</p>}
    {!loading&&!operator&&<p className={css.notice}>Choose the workspace whose saved information you want to open.</p>}
    {state.error&&<p className={css.error} role="alert">{state.error}</p>}
    {fileError&&<p className={css.error} role="alert">{fileError}</p>}
    {tab==='load'&&<><h2>Loads</h2>{loads.map(load=>{
      const route=snapshots['route:'+load.id]?.value||[
        {kind:'pickup',address:load.pickup_address,at:load.pickup_at,zone:load.pickup_timezone,reference:load.pickup_number},
        {kind:'delivery',address:load.delivery_address,at:load.delivery_at,zone:load.delivery_timezone,reference:load.delivery_number}];
      const savedFiles=files.filter(row=>row.document.load_id===load.id);
      return <details key={load.id} className={css.card} open={['assigned','picked_up'].includes(load.status)}>
        <summary>{load.load_number}<small>{load.broker_name} · {(load.status||'').replaceAll('_',' ')}</small></summary>
        <div className={css.detail}>{route.map((stop,i)=><SavedStop key={stop.key||i} stop={stop}/>)}
          {load.reefer_instructions&&<><h3>Reefer instructions</h3><p>{load.reefer_instructions}</p></>}
          {load.steps?.map((step,i)=><section key={i}><h3>{step.title}</h3><p>{step.detail}</p></section>)}
          {load.broker_rules&&<><h3>Broker information</h3><dl className={css.pairs}>{Object.entries(load.broker_rules).filter(([,v])=>text(v)).map(([key,value])=><Pair key={key} name={fieldName(key)} value={value}/>)}</dl></>}
          <p className={css.timestamp}>Saved {savedTime(snapshots['route:'+load.id]?.savedAt||snapshots.loads?.savedAt)}</p>
          {savedFiles.length>0&&fileList(savedFiles)}
        </div>
      </details>;
    })}{!loading&&operator&&!loads.length&&<p className={css.notice}>{snapshots.loads?'No assigned loads in this workspace’s saved information. Reconnect to check for updates.':'No load information has been saved on this phone yet. Open your loads once while connected.'}</p>}</>}
    {tab==='pay'&&<><h2>Pay</h2>{!pay?.rows?.length&&pay?.weeks?.map((week,i)=><article key={week.settlement_id||week.id||i} className={css.card}><div className={css.detail}>
      <h3>Week of {week.week_start||week.period_start||'saved statement'}</h3>
      <dl className={css.pairs}><Pair name="Status" value={week.status}/><Pair name="Gross" value={amount(week.gross_cents)}/><Pair name={pay.kind==='owner'?'Recorded margin':'Net'} value={amount(pay.kind==='owner'?week.margin_cents:week.net_cents??week.estimated_net_cents)}/></dl>
    </div></article>)}
      {pay?.rows?.map(row=><article key={row.key} className={css.card}><div className={css.detail}><h3>{row.date||row.key}</h3><p>{row.paidDate?'Paid '+row.paidDate:row.status||row.source||'Saved pay record'}</p>{row.amount!=null&&<p>{row.amountLabel?row.amountLabel+' · ':''}{amount(row.amount)}</p>}</div></article>)}
      {!pay&&!loading&&operator&&<p className={css.notice}>Open Pay once while connected to save your pay information on this phone.</p>}
      {fileList(files.filter(row=>/settlement|payment|pay|statement|invoice/i.test([row.document.kind,row.document.category,row.document.title,row.document.file_name].filter(Boolean).join(' '))))}
      {pay&&<p className={css.timestamp}>Saved {savedTime(snapshots.pay.savedAt)}. Check for updated payment status when connected.</p>}
    </>}
    {tab==='docs'&&<><h2>Documents</h2>{fileList(files)}
      {wallet?.docs?.filter(doc=>!files.some(row=>row.document.id===doc.id)).map(doc=><article className={css.card} key={doc.id}><div className={css.detail}><h3>{doc.title||doc.file_name}</h3><p>File not downloaded on this phone. Open it while connected to save an offline copy.</p></div></article>)}
      {!loading&&operator&&!files.length&&<p className={css.notice}>No originals have been saved on this phone yet. Open a document while connected to keep its verified copy here.</p>}
    </>}
    {tab==='truck'&&<><h2>Truck</h2><article className={css.card}><div className={css.detail}><dl className={css.pairs}><Pair name="Driver" value={operator?.driver_name}/><Pair name="Company" value={operator?.company_name}/><Pair name="Truck" value={operator?.truck_number||operator?.truck}/><Pair name="Trailer" value={operator?.trailer_number||operator?.trailer}/></dl></div></article>
      {Array.isArray(truck)&&truck.map((record,i)=><article className={css.card} key={record.id||i}><div className={css.detail}><h3>{record.summary||record.vendor||record.service_type||'Maintenance record'}</h3><p>{record.service_date||record.recorded_date||record.date}</p><p>{record.description||record.notes}</p>{(record.amount_cents??record.total_cents)!=null&&<p>{amount(record.amount_cents??record.total_cents)}</p>}</div></article>)}
      {!truck&&!loading&&operator&&<p className={css.notice}>Open Truck while connected to save your maintenance records.</p>}
    </>}
    <nav className={css.tabs} aria-label="Operator tabs">{['load','pay','docs','truck'].map(key=><button key={key} type="button" aria-pressed={tab===key} onClick={()=>{setTab(key);window.scrollTo(0,0);}}>{key.toUpperCase()}</button>)}</nav>
    {opened&&selectionReady&&opened.scope===viewKey&&<SavedOriginal file={opened} close={()=>setOpened(null)}/>}
  </section>;
}
