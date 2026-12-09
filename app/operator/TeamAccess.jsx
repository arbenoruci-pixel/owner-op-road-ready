'use client';

import React, {useEffect, useRef, useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {api, rpc, ReadState, useRead} from './Step3Workspace.jsx';
import {companyInvitationUrl} from '../../lib/rr-lease/company-invitation.js';
import styles from './teamAccess.module.css';

const labels = {pending:'Pending acceptance', active:'Accepted · Full access', accepted:'Accepted · Full access', expired:'Expired', revoked:'Access removed'};

function TeamMembers({ownerId}) {
  const client = usePortalClient();
  const [version, refresh] = useState(0);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [link, setLink] = useState(null);
  const [delivery, setDelivery] = useState({});
  const [confirm, setConfirm] = useState(null);
  const lock = useRef(false);
  const active = useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const state = useRead(() => rpc(client, 'rr_company_team', {p_owner:ownerId}), [client, ownerId, version]);

  async function perform(work) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result=await work();
      if(active.current) { setNotice(result); setConfirm(null); }
    } catch (err) {
      if(active.current) setError(err.message || 'Could not update team access.');
    } finally {
      lock.current = false;
      if(active.current) { setBusy(false); refresh(n => n + 1); }
    }
  }
  function invite(address, fromInput=false) {
    return perform(async () => {
      const mailbox=address.trim().toLowerCase();
      if(link?.email!==mailbox) setLink(null);
      try {
        await api(client, 'team/invite', {ownerId, email:mailbox});
        if(!active.current) return '';
        setDelivery(current=>({...current,[mailbox]:'Email submitted · Delivery not confirmed'}));
      } catch (err) {
        if(active.current) setDelivery(current=>({...current,[mailbox]:'Email delivery not confirmed'}));
        throw err;
      }
      if (fromInput) setEmail('');
      return 'Invitation email submitted for ' + mailbox + '. Delivery is not confirmed. You can also copy the invitation link.';
    });
  }
  async function copyLinkValue(value) {
    if(!active.current) return '';
    setLink(value);
    try {
      if (!navigator.clipboard?.writeText) throw Error();
      await navigator.clipboard.writeText(value.url);
      return 'Invitation link copied. Share it with ' + value.email + '.';
    } catch {
      return 'Invitation link ready. Select and copy the link below.';
    }
  }
  function copyExisting(member) {
    return perform(()=>copyLinkValue({id:member.id,email:member.email,url:companyInvitationUrl(member.id)}));
  }
  function createLink(address,fromInput=false) {
    return perform(async()=>{
      const mailbox=address.trim().toLowerCase();
      setLink(null);
      const result=await api(client,'team/link',{ownerId,email:mailbox});
      if(!active.current) return '';
      const url=companyInvitationUrl(result.id);
      if(result.url!==url || result.email!==mailbox) throw Error('Could not verify this invitation link. Refresh the team list.');
      if(fromInput) setEmail('');
      return copyLinkValue({id:result.id,email:mailbox,url});
    });
  }
  return <div className={styles.body}>
    <form onSubmit={e => {
      e.preventDefault();
      if(e.nativeEvent.submitter?.value==='email') void invite(email.trim(),true);
      else void createLink(email.trim(), true);
    }}>
      <label>Employee email<input type="email" required autoCapitalize="none" autoCorrect="off" spellCheck="false"
        value={email} maxLength={254} onChange={e => {setEmail(e.target.value);setLink(null);}} disabled={busy}/></label>
      <p>A Company Admin can manage your drivers, loads, documents, payments, settlements and team access.</p>
      <div className={styles.actions}>
        <button type="submit" value="link" disabled={busy || !email.trim()}>Create invitation link</button>
        <button type="submit" value="email" disabled={busy || !email.trim()}>Send full-access invitation by email</button>
      </div>
    </form>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    {link && <section className={styles.link} aria-label="Share invitation">
      <label>Invitation link for {link.email}<input type="text" readOnly value={link.url}
        onFocus={e=>e.target.select()} onClick={e=>e.currentTarget.select()}/></label>
      <button type="button" disabled={busy} onClick={()=>perform(()=>copyLinkValue(link))}>Copy link again</button>
      <p>Share this link in WhatsApp or a message. The recipient must sign in with <strong>{link.email}</strong> and accept the invitation. First-time access requires email verification.</p>
    </section>}
    <ReadState state={state}>{members => <div className={styles.members}>
      {members.map(member => <div className={styles.member} key={member.id}>
        <strong>{member.email}</strong><small>{labels[member.status] || member.status}</small>
        {member.status==='pending' && delivery[member.email] && <small>{delivery[member.email]}</small>}
        {['pending','expired'].includes(member.status) && <div className={styles.actions}>
          <button type="button" disabled={busy} onClick={()=>member.status==='pending'?copyExisting(member):createLink(member.email)}>
            {member.status==='pending'?'Copy Invitation Link':'Renew invitation link'}
          </button>
          <button type="button" disabled={busy} onClick={() => invite(member.email)}>Resend invitation by email</button>
        </div>}
        {['active','accepted','pending'].includes(member.status) && (confirm===member.id ? <div>
          <p>{member.status==='pending'?'Cancel this invitation?':'Remove company access for '+member.email+'?'}</p>
          <button type="button" disabled={busy} onClick={() => perform(async () => {
            await rpc(client, 'rr_company_revoke_admin', {p_owner:ownerId,p_invite_id:member.id});
            setLink(null);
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
