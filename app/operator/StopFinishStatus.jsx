'use client';

import {useState,useSyncExternalStore} from 'react';
import {stopArrivalTime} from '../../supabase/functions/_shared/arrival-message.js';
import {stopFinishCommand,finishHold,heldMailProgress} from './stopFinish.js';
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
  const work=waiting&&snapshot&&heldMailProgress(snapshot.entries,queue.scope,command,stop,hold);
  return {waiting,confirmed,issue,queue,work,zone:stop.zone};
}

export default function StopFinishStatus({finish,refresh,disabled,label}) {
  const [checking,setChecking]=useState(false);
  const [result,setResult]=useState('');
  const {issue,queue,work,zone}=finish;
  const mailStatus=work?.review?'Finish on hold · Broker email needs office review':'Finish pending · Broker email unconfirmed';
  async function check(){
    setChecking(true);setResult('');
    try{
      const state=await queue.checkUpdates({verifyOnly:true});
      refresh();
      setResult(navigator.onLine===false?'Offline. Reconnect to sync.':state.error||'Status checked.');
    }catch{setResult('Could not check. Reconnect and try again.');}
    finally{setChecking(false);}
  }
  return <div className={ui.finishStatus} data-held={!!issue} role={issue?'alert':'status'} style={issue?{background:"#fff1f2",color:"#991b1b",border:"2px solid #b91c1c"}:undefined}>
    <div><span aria-hidden="true">{issue?'!':'↻'}</span>
      <strong>{work?mailStatus:issue?label+' needs attention':'Finish saved · Sync pending'}</strong>
    </div>
    {work?<>
      <small>{label==='Pickup'?'Loading':'Unloading'} {work.handledAt?
        'confirmed by MyLoad · '+stopArrivalTime(work.handledAt,zone):'· Awaiting server confirmation'}</small>
      <small>Files received by MyLoad · {work.received} of {work.total} verified</small>
      {work.review&&issue?.reason&&<small>{issue.reason}</small>}
      <small>{work.review?'Release pending. Contact dispatch before leaving.':'MyLoad will check again when connected. Confirm release with dispatch.'} Do not resend the files.</small>
    </>:<>
      <small>{issue?issue.reason:label+' is saved on this phone. You can continue in MyLoad while it syncs.'}</small>
      <small>{issue?issue.next:'No need to tap Finish again.'}</small>
    </>}
    <button type="button" className={ui.secondary} disabled={disabled||checking} onClick={check}>
      {checking?'Checking…':'Check status'}
    </button>
    {result&&<small>{result}</small>}
  </div>;
}
