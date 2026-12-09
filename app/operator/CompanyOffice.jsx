'use client';

import { useCallback, useEffect, useState } from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {rows} from './portalData.js';
import CarrierControl from './Step3Carrier.jsx';
import DriverPay, {OwnPay} from './DriverPay.jsx';
import css from './step3.module.css';
import inboxStyle from './companyInbox.module.css';

export function officeLocation(search) {
  const params = new URLSearchParams(search);
  return params.get('company') === '1' || params.has('invite');
}

export default function CompanyOffice({session, renderOwnerTools}) {
  const client = usePortalClient();
  const [data,setData] = useState(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [revision,setRevision] = useState(0);
  const [refresh,setRefresh] = useState(0);
  const [legacy,setLegacy] = useState(false);
  const [showPay,setShowPay] = useState(false);
  const [selected,setSelected] = useState('');
  const retry = useCallback(()=>setRevision(n=>n+1),[]);
  const reload = useCallback(()=>setRefresh(n=>n+1),[]);

  useEffect(()=>{
    let current = true;
    async function open(){
      const [offices,operators,invites] = await Promise.all([
        rows(client.rpc('rr_company_my_offices')),
        rows(client.rpc('rr_company_office_operators')),
        rows(client.rpc('rr_company_pending_admin_invites')),
      ]);
      if (!current) return;
      // Each grant belongs to one company. Only its own active workspaces are office targets.
      if (offices.length>1) throw Error('Company access needs review.');
      const office = offices[0];
      const managed = office ? operators.filter(o=>o.carrier_user_id===office.owner_id) : [];
      setData({office,managed,invites});
      setError('');
    }
    open().catch(()=>{if(current){setData(null);setError('Could not verify company access.');}});
    return ()=>{current=false;};
  },[client,session.user.id,revision]);

  useEffect(()=>{
    function resume(){if(document.visibilityState==='visible') retry();}
    document.addEventListener('visibilitychange',resume);
    return ()=>document.removeEventListener('visibilitychange',resume);
  },[retry]);

  async function accept(invite){
    if(busy)return;
    setBusy(true);setError('');
    try{
      const {error} = await client.rpc('rr_company_accept_admin',{p_invite_id:invite.id});
      if(error)throw error;
      const url = new URL(window.location.href);
      url.searchParams.delete('invite');
      if(!renderOwnerTools)url.searchParams.set('company','1');
      window.history.replaceState(window.history.state,'',url);
      retry();
    }catch{setError('Could not accept this invitation. Check the signed-in email and refresh the invitation list.');}
    finally{setBusy(false);}
  }

  const office=data?.office;
  const owner=office?.role==='owner' && office.owner_id===session.user.id;
  const manager=office?.role==='admin';
  const managed=data?.managed||[];
  const operator=managed.find(o=>o.id===selected)||managed.find(o=>o.workspace_kind==='carrier')||managed[0];
  const requested=typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('invite');
  const invites=(data?.invites||[]).filter(invite=>!requested || invite.id===requested);
  const companyName=managed.find(o=>o.workspace_kind==='carrier')?.company_name;
  const inbox=(owner||manager)&&!showPay&&!legacy;
  const actions=<div className={css.bar}>
          <button type="button" aria-pressed={showPay} onClick={()=>{setLegacy(false);setShowPay(v=>!v);}}>{showPay?'Back to company control':'Payment history'}</button>
          {owner && renderOwnerTools && <button type="button" onClick={()=>{setShowPay(false);setLegacy(value=>!value);}}>{legacy?'Company control':'Other carrier tools'}</button>}
        </div>;
  return <section className={inbox?css.shell+' '+inboxStyle.canvas:css.shell} data-theme={inbox?'dark':'light'}>
    <div className={css.content}>
      {(!data || invites.length>0 || !office) && <p>{session.user.email}</p>}
      {error&&<p role="alert">{error} <button type="button" onClick={retry}>Check access again</button></p>}
      {!data&&!error&&<p role="status">Checking company access…</p>}
      {invites.map(invite=><section key={invite.id} className={css.panel}>
        <h2>{invite.company_name}</h2><p>You’re invited to manage this company as a Company Admin.</p>
        <button type="button" disabled={busy} onClick={()=>accept(invite)}>Accept invitation</button>
      </section>)}
      {data && !office && !invites.length && !error && <p role="status">
        {requested?'This invitation is unavailable for the signed-in email.':'No company access is assigned to this email.'}
        {' '}<button type="button" onClick={retry}>Check access again</button>
      </p>}
      {(owner||manager) && <>
        {companyName&&!inbox&&<h1>{companyName}</h1>}
        {!inbox&&actions}
        {(showPay || (owner && renderOwnerTools && legacy)) && operator ? <>
          {managed.length>1 && <label>Workspace<select value={operator.id} onChange={e=>setSelected(e.target.value)}>
            {managed.map(o=><option key={o.id} value={o.id}>{o.company_name} · {o.driver_name}</option>)}
          </select></label>}
          {showPay ? operator.workspace_kind==='carrier' ?
            <OwnPay key={operator.id} operator={operator} refresh={refresh} viewerId={session.user.id}/> :
            <DriverPay key={operator.id} operator={operator} refresh={refresh} viewerId={session.user.id} driverPreview/> :
            renderOwnerTools(operator)}
        </> : <CarrierControl viewerId={session.user.id} onSelectOperator={setSelected} tools={actions} key={office.owner_id} ownerId={office.owner_id} canManageTeam canIssueActivationCodes={owner} operators={managed} refresh={refresh} done={reload}/>}
      </>}
    </div>
  </section>;
}
