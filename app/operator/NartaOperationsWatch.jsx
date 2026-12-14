'use client';
import React from 'react';
import d from './nartaDashboard.module.css';
const kinds={requirement_reminder:'Unconfirmed broker task',pickup_progress:'Pickup completion check',delivery_progress:'Delivery completion check',broker_driver_name:'Assigned driver name reply'};
const states={accepted:'Accepted by provider',unknown:'Outcome uncertain · verify',failed:'Failed · review',queued:'Waiting for verified check',submitting:'Submitting',no_longer_eligible:'No longer eligible'};
export default function NartaOperationsWatch({status,busy,onNameReply}){
 return <details className={d.fold}>
  <summary><span>Proactive operations watch</span><small>{!status?'Unavailable':status.enabled?(status.pending+' eligible'):'Paused'}</small></summary>
  <div className={d.settingBody}>
   <p className={d.muted}>Current pickup and delivery events, accepted driver requirements, and pending RateCon PDFs are checked using existing records. No paid inference is needed.</p>
   {status?<>
    <div className={d.inline}><span>Conditional driver reminders</span><strong>{status.reminders?'ON':'OFF'}</strong></div>
    <div className={d.inline}><span>RateCon PDF candidates awaiting review</span><strong>{status.rateCandidates}</strong></div>
    <small>Original PDFs enter the existing Smart Reader review. Dispatch confirms driver assignment and current load details.</small>
    <label className={d.toggle}><input type="checkbox" checked={Boolean(status.brokerNameReply)} disabled={busy||(!status.enabled&&!status.brokerNameReply)} onChange={e=>onNameReply(e.target.checked)}/><span>Automatically reply with verified assigned driver name</span></label>
    <small>Only a new, exact name request from the assigned broker on an active load. Broad requests, phone, equipment, sensitive details, rate or route changes stay with dispatch. All other AI-created broker emails require approval.</small>
    {status.recent?.length>0&&<details className={d.source}><summary>Reminder and reply history</summary>{status.recent.map(x=><p key={x.id}>#{x.loadNumber} · {kinds[x.kind]||'Operations check'}<br/><small>{states[x.status]||'Review status'}</small></p>)}</details>}
   </>:<small>Could not verify the proactive monitor. Check the existing Broker Watch and original workflow records.</small>}
  </div>
 </details>;
}
