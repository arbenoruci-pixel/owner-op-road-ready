'use client';

import {useState,useSyncExternalStore} from 'react';
import {stopFinishCommand,finishHold} from './stopFinish.js';
import {savedStepIssue} from './operatorWorkflowIssues.js';
import ui from './pickupWizard.module.css';

const noop=()=>()=>{};
const empty=()=>null;

// Follow the saved command across remounts, including before a route refresh.
// An offline projection may carry an optimistic doneAt even without a receipt.
export function useStopFinish(queue,load,stop) {
  const snapshot=useSyncExternalStore(queue?.subscribe||noop,queue?.snapshot||empty,empty);
  const command=stopFinishCommand(queue,load.id,stop);
  const confirmed=command?.state==='confirmed' && command.result?.doneAt;
  const waiting=!!command && !confirmed && !(stop.doneAt && !stop.pendingSync);
  const hold=waiting&&snapshot&&finishHold(snapshot.entries,command);
  const issue=hold&&savedStepIssue(hold,queue.scope,snapshot.entries,[load]);
  return {waiting,confirmed,issue,queue};
}

export default function StopFinishStatus({finish,refresh,disabled,label}) {
  const [checking,setChecking]=useState(false);
  const [result,setResult]=useState('');
  const {issue,queue}=finish;
  async function check(){
    setChecking(true);setResult('');
    try{
      const state=await queue.checkUpdates({verifyOnly:true});
      refresh();
      setResult(navigator.onLine===false?'Offline. Reconnect to sync.':state.error||'Status checked.');
    }catch{setResult('Could not check. Reconnect and try again.');}
    finally{setChecking(false);}
  }
  return <div className={ui.finishStatus} data-held={!!issue} role="alert" style={{background:"#fff1f2",color:"#991b1b",border:"2px solid #b91c1c"}}>
    <div><span aria-hidden="true">{issue?'!':'↻'}</span>
      <strong>{issue?label+' needs attention':'Finish saved on phone · Server confirmation pending'}</strong>
    </div>
    <small>{issue?issue.reason:label+' is saved on this phone. Keep MyLoad open with a connection until sync finishes.'}</small>
    <small>{issue?issue.next:'No need to tap Finish again.'}</small>
    <button type="button" className={ui.secondary} disabled={disabled||checking} onClick={check}>
      {checking?'Checking…':'Check status'}
    </button>
    {result&&<small>{result}</small>}
  </div>;
}
