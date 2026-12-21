'use client';
import React,{useEffect,useMemo,useState} from 'react';
import {auditAccountId} from '../smart-import/truckAuditData.js';
import {loadOwnerMyLoadAuditSource} from '../smart-import/myLoadAuditSource.js';
import {DEVICE_EVENT,deviceSessionStatus} from '../../../../lib/owner-op-cloud/deviceSessionV110463.js';
import {legacyFolderHref} from '../../../../app/operator/legacyFolderLink.js';
import {LearningControl} from './FreightLearning.jsx';
import {projectMyLoad} from './linkedLoads.js';

function activeOwner() {
  const lease=deviceSessionStatus();
  return lease?.active && !lease.receive && auditAccountId()===lease.uid ? lease.uid : '';
}
const empty={status:'unlinked',loads:[]};
export function useMyLoad(enabled=true) {
  const [revision,setRevision]=useState(0);
  const [result,setResult]=useState(empty);
  const [entry]=useState(auditAccountId);
  useEffect(()=>{
    if (!enabled) {setResult(empty);return;}
    let seq=0, checked='', disposed=false;
    async function refresh() {
      const accountId=activeOwner();
      if (!accountId || (entry && accountId!==entry)) {
        ++seq; checked=''; setResult(navigator.onLine ? empty : {status:'unavailable',loads:[]});return;
      }
      const {generation,sid}=deviceSessionStatus();
      const key=JSON.stringify([accountId,generation,sid]);
      if (checked===key) return;
      checked=key;
      const id=++seq;
      setResult(previous=>previous.accountId===accountId ? {...previous,busy:true} : {status:'loading',loads:[]});
      const data=await loadOwnerMyLoadAuditSource({accountId,includeAllReady:true});
      if (disposed || id!==seq) return;
      const live=deviceSessionStatus();
      if (accountId!==activeOwner() || live?.generation!==generation || live.sid!==sid) {
        checked='';setResult(empty);return;
      }
      setResult({...data,accountId});
    }
    const retry=()=>{checked='';refresh();};
    const storage=e=>{if (!e.key || ['owner-op-account-data-owner-v1','owner-op-prototype-auth-v1'].includes(e.key)) retry();};
    refresh();
    window.addEventListener(DEVICE_EVENT,refresh);
    window.addEventListener('online',retry);
    window.addEventListener('offline',retry);
    window.addEventListener('storage',storage);
    window.addEventListener('pageshow',retry);
    return ()=>{
      disposed=true;
      window.removeEventListener(DEVICE_EVENT,refresh);
      window.removeEventListener('online',retry);
      window.removeEventListener('offline',retry);
      window.removeEventListener('storage',storage);
      window.removeEventListener('pageshow',retry);
    };
  },[entry,enabled,revision]);
  const source=enabled && (!result.accountId || result.accountId===auditAccountId()) ? result : empty;
  const folders=useMemo(()=>projectMyLoad(source),[source]);
  return {source,folders,reload:()=>setRevision(n=>n+1)};
}

export function MyLoadStatus({bridge}) {
  const {source,folders,reload}=bridge;
  if (source.status==='unlinked') return null;
  if (source.status==='loading') return <p role="status">Checking MyLoad…</p>;
  const count=folders.reduce((n,f)=>n+f.documents.length,0);
  if (!count && !folders.length && source.status==='loaded') return <LearningControl key={source.accountId} owner={source.accountId}/>;
  return <><div className="rr-linked-status"><span role="status">{source.status==='loaded'
    ? <>MyLoad · {folders.length} {folders.length===1?'load':'loads'} · {count} {count===1?'file':'files'}</>
    : 'MyLoad unavailable. Showing RoadReady files.'}</span>
    <button type="button" onClick={reload} disabled={source.busy}>{source.busy?'Checking…':'Refresh'}</button>
  </div>
    {source.status==='loaded'&&<LearningControl key={source.accountId} owner={source.accountId}/>}
  </>;
}

export function useEarlierFolder({folders,loads,loading,source,onSelect}) {
  const [notice,setNotice]=useState('');
  const [anchor,setAnchor]=useState(()=>typeof location==='undefined'?'':location.hash);
  useEffect(()=>{
    const update=()=>setAnchor(location.hash);
    window.addEventListener('hashchange',update);
    return ()=>window.removeEventListener('hashchange',update);
  },[]);
  useEffect(()=>{
    if (loading || !/^#rr-folder=(?:[a-f0-9]{64}|all)$/.test(anchor) || location.hash!==anchor) return;
    function finish(folderId,message='') {
      if (location.hash!==anchor) return;
      history.replaceState(history.state,'',location.pathname+location.search);
      setAnchor('');setNotice(message);onSelect(folderId);
    }
    if (anchor==='#rr-folder=all') {finish('');return;}
    if (source.status==='loading' || !source.accountId) return;
    const account=source.accountId;
    let cancelled=false;
    async function open() {
      const matches=await Promise.all(loads.map(async row=>{
        const no=String(row.loadNo || row.canonicalLoadNo || row.loadNumber || '').trim().toUpperCase();
        if (!row.id || !no || row.deleted || row.deletedAt || (row.workspaceId || row.accountId || account)!==account) return null;
        const url=await legacyFolderHref(account,JSON.stringify(['business','loads',row.id]),no);
        return url==='/'+anchor ? {id:row.id,no} : null;
      }));
      if (cancelled || activeOwner()!==account) return;
      const found=matches.filter(Boolean);
      const target=found.length===1 && folders.find(f=>!f.shipment && f.source.id===found[0].id && f.reference===found[0].no);
      if (target) finish(target.id);
      else finish('','This folder could not be matched on this device. Check the account or search the saved folders.');
    }
    open();
    return ()=>{cancelled=true;};
  },[anchor,folders,loads,loading,source,onSelect]);
  return notice;
}
