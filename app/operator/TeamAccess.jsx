'use client';

import React, {useRef, useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {api, rpc, ReadState, useRead} from './Step3Workspace.jsx';
import styles from './teamAccess.module.css';

const labels = {pending:'Pending acceptance', active:'Full access', accepted:'Full access', expired:'Expired', revoked:'Access removed'};

function TeamMembers({ownerId}) {
  const client = usePortalClient();
  const [version, refresh] = useState(0);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(null);
  const lock = useRef(false);
  const state = useRead(() => rpc(client, 'rr_company_team', {p_owner:ownerId}), [client, ownerId, version]);

  async function perform(work) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      setNotice(await work());
      setConfirm(null);
    } catch (err) {
      setError(err.message || 'Could not update team access.');
    } finally {
      lock.current = false;
      setBusy(false);
      refresh(n => n + 1);
    }
  }
  function invite(address, fromInput=false) {
    return perform(async () => {
      await api(client, 'team/invite', {ownerId, email:address});
      if (fromInput) setEmail('');
      return 'Invitation sent to ' + address + '.';
    });
  }
  return <div className={styles.body}>
    <form onSubmit={e => { e.preventDefault(); void invite(email.trim(), true); }}>
      <label>Employee email<input type="email" required autoCapitalize="none" autoCorrect="off" spellCheck="false"
        value={email} maxLength={254} onChange={e => setEmail(e.target.value)} disabled={busy}/></label>
      <p>A Company Admin can manage your drivers, loads, documents, payments, settlements and team access.</p>
      <button type="submit" disabled={busy || !email.trim()}>Send full-access invitation</button>
    </form>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    <ReadState state={state}>{members => <div className={styles.members}>
      {members.map(member => <div className={styles.member} key={member.id}>
        <strong>{member.email}</strong><small>{labels[member.status] || member.status}</small>
        {['pending','expired'].includes(member.status) && <button type="button" disabled={busy} onClick={() => invite(member.email)}>Resend invitation</button>}
        {['active','accepted','pending'].includes(member.status) && (confirm===member.id ? <div>
          <p>{member.status==='pending'?'Cancel this invitation?':'Remove company access for '+member.email+'?'}</p>
          <button type="button" disabled={busy} onClick={() => perform(async () => {
            await rpc(client, 'rr_company_revoke_admin', {p_owner:ownerId,p_invite_id:member.id});
            return 'Access removed for '+member.email+'.';
          })}>Confirm</button> <button type="button" disabled={busy} onClick={() => setConfirm(null)}>Keep</button>
        </div> : <button type="button" disabled={busy} onClick={() => setConfirm(member.id)}>{member.status==='pending'?'Cancel invitation':'Remove access'}</button>)}
      </div>)}
    </div>}</ReadState>
  </div>;
}
export default function TeamAccess({ownerId}) {
  const [open, setOpen] = useState(false);
  if (!ownerId) return null;
  return <details className={styles.team} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Team &amp; access</summary>
    {open && <TeamMembers key={ownerId} ownerId={ownerId}/>}
  </details>;
}
