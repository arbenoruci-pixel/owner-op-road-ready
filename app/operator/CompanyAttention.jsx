'use client';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {brokerSelection,resolvedBrokerNotes} from './companyDecisions.js';
import {readHidden,reminderKey,reminderStorageKey,setHidden} from './companyReminderState.js';
import s from './companyInbox.module.css';

const formatter=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const when=iso=>Number.isFinite(Date.parse(iso))?formatter.format(Date.parse(iso))+' CT':'';
const describe=item=>item.title+' · '+(item.loadNumber?'#'+item.loadNumber:item.driverName);

export function useAttention({today,decisions,brokerActions,ownerId,viewerId}){
  const key=reminderStorageKey(ownerId,viewerId);
  const archiveRef=useRef(null),lock=useRef(false);
  const [hidden,save]=useState({key:'',ids:[]});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(''),5500);
    return ()=>clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    function sync(){
      try{save({key,ids:readHidden(window.localStorage,key)});}
      catch{save({key,ids:[]});}
    }
    function changed(event){if(!event.key||event.key===key)sync();}
    sync();
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[key]);
  const {visible,history,byId}=useMemo(()=>{
    const drivers=new Map(today?.drivers.map(d=>[d.operatorId,d]));
    const memos=viewerId===ownerId&&Array.isArray(brokerActions)?brokerActions:[];
    // Match partitionBrokerMemo's first occurrence for duplicate IDs.
    const byId=new Map();
    for(const n of memos)if(n&&!byId.has(n.memoId))byId.set(n.memoId,n);
    const history=resolvedBrokerNotes(today,memos),visible=[];
    for(const item of decisions){
      if(item.kind==='broker-email'||item.kind==='broker-holds'){visible.push(item);continue;}
      const driver=drivers.get(item.operatorId);
      const id=reminderKey(item,driver),old=reminderKey(item,driver,true);
      const entry={...item,reminder:id};
      if(hidden.key===key&&hidden.ids.includes(id))history.push(entry);
      else if(hidden.key===key&&hidden.ids.includes(old))history.push({...entry,reminder:old});
      else visible.push(entry);
    }
    return {history,visible,byId};
  },[today,brokerActions,decisions,hidden,key,ownerId,viewerId]);
  function hide(item,value){
    setError('');setNotice('');
    try{save({key,ids:setHidden(window.localStorage,key,item.reminder,value)});}
    catch{setError('Could not save this reminder on this device. Check browser storage and try again.');}
  }
  async function archive(notes,value=true,resolvedItem=null){
    if(lock.current||viewerId!==ownerId||!notes.length)return;
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{
      if(!await archiveRef.current?.(notes,value))throw Error();
      if(resolvedItem&&resolvedItem.memoIds.length>1)
        setNotice(describe(resolvedItem)+' resolved. Other broker notes are still open.');
    }catch{
      setError('Could not confirm that change. Refresh the inbox and check the latest broker message.');
    }finally{lock.current=false;setBusy(false);}
  }
  return {visible,history,byId,archiveRef,archive,hide,error,busy,notice};
}

function BrokerDetails({notes,item,control}){
  const {archive,busy}=control;
  const many=notes.length>1;
  return <details className={s.brokerNotes}>
    <summary>{many?'Review '+notes.length+' notes':'View note'}</summary>
    <div className={s.noteList}>
      {many&&<button type="button" disabled={busy} className={s.hideAction} onClick={()=>{
        if(window.confirm('Archive all '+notes.length+' listed broker notes for #'+item.loadNumber+'? Load requirements stay unchanged. New messages will still appear.'))archive(notes);
      }}>Archive all {notes.length} notes</button>}
      {notes.map(note=><div key={note.memoId}>
        <span>{when(note.receivedAt)}</span>
        <p>{note.quote}</p>
        {many&&<button type="button" disabled={busy} className={s.hideAction} onClick={()=>archive([note])}>Archive this note</button>}
      </div>)}
    </div>
  </details>;
}

export function AttentionActions({item,control}){
  if(item.kind!=='broker-email')return <div className={s.issueButtons}>
    <button type="button" className={s.hideAction} aria-label={'Hide for me · '+describe(item)}
      onClick={()=>control.hide(item,true)}>Hide for me</button>
  </div>;
  const {notes,current}=brokerSelection(item,control.byId);
  if(!current.length)return null;
  return <div className={s.issueButtons}>
    <BrokerDetails notes={notes} item={item} control={control}/>
    <button type="button" className={s.resolveAction} disabled={control.busy}
      aria-label={'Mark resolved · '+describe(item)} onClick={()=>control.archive(current,true,item)}>✓ Mark resolved</button>
  </div>;
}

export function AttentionHistory({control}){
  if(!control.history.length)return null;
  return <details className={s.resolved}>
    <summary>Resolved &amp; hidden · {control.history.length}</summary>
    {control.history.map(item=><div key={item.id} className={s.historyItem}>
      <span><strong>{describe(item)}</strong>
        <small>{item.memo?'Broker note · '+when(item.memo.receivedAt):'Hidden on this device'}</small>
        {item.memo&&<details><summary>View note</summary><p>{item.memo.quote}</p></details>}
      </span>
      <button type="button" aria-label={'Restore · '+describe(item)} disabled={control.busy}
        onClick={()=>item.memo?control.archive([item.memo],false):control.hide(item,false)}>Restore</button>
    </div>)}
  </details>;
}
