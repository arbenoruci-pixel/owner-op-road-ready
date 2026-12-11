'use client';

import {createContext,useContext,useEffect} from 'react';
import {operatorOfflineStore} from './operatorOfflineData.js';

export const OperatorOfflineContext=createContext(null);

// Capture the verified scope before scheduling. A workspace change cancels the
// pending write; the store also rejects any revoked account generation.
export function useSaveOfflineSnapshot(kind,value,{enabled=true}={}) {
  const scope=useContext(OperatorOfflineContext);
  useEffect(()=>{
    if(!enabled || !scope?.userId || !scope?.operatorId || !kind || value==null)return;
    const timer=setTimeout(()=>{
      void operatorOfflineStore.saveSnapshot(scope,kind,value).catch(()=>{});
    },120);
    return()=>clearTimeout(timer);
  },[scope,kind,value,enabled]);
}
