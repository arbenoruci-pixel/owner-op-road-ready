'use client';

import React, {useEffect, useRef, useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {api, rpc, ReadState, useRead} from './Step3Workspace.jsx';
import {companyInvitationUrl} from '../../lib/rr-lease/company-invitation.js';
import styles from './teamAccess.module.css';

const labels = {pending:'Pending acceptance', active:'Accepted · Full access', accepted:'Accepted · Full access', expired:'Expired', revoked:'Access removed'};

function ActivationCode({value,busy,perform}) {
  const [expired,setExpired]=useState(()=>Date.parse(value.expiresAt)<=Date.now());
  useEffect(()=>{
    const remaining=Date.parse(value.expiresAt)-Date.now();
    if(remaining<=0){setExpired(true);return;}
    const timeout=setTimeout(()=>setExpired(true),remaining);
    return()=>clearTimeout(timeout);
  },[value.expiresAt]);
  const expires=new Date(value.expiresAt).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  async function copy(text){
    if(Date.parse(value.expiresAt)<=Date.now())return 'This activation code has expired. Create a new code.';
    try{
      if(!navigator.clipboard?.writeText)throw Error();
      await navigator.clipboard.writeText(text);
      return 'Activation details copied. Share them with '+value.email+'.';
    }catch{return 'Select and copy the activation code and link below.';}
  }
  const instructions=['MyLoad company invitation for '+value.email,'Open: '+value.activationUrl,
    'Activation code: '+value.code,'Expires: '+expires,
    'Enter your email and this code, then choose your own password. This code works once.'].join('\n\n');
  return <section className={styles.link} aria-label="Share activation code">
    <strong>Activation for {value.email}</strong>
    {expired?<p role="status">Activation code expired. Create a new code.</p>:<>
      <label>Activation code<input className={styles.code} type="text" readOnly value={value.code}
        onFocus={e=>e.target.select()} onClick={e=>e.currentTarget.select()}/></label>
      <small>One use · Expires {expires}</small>
      <label>Activation link<input type="text" readOnly value={value.activationUrl}
        onFocus={e=>e.target.select()} onClick={e=>e.currentTarget.select()}/></label>
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={()=>perform(()=>copy(value.code))}>Copy code</button>
        <button type="button" disabled={busy} onClick={()=>perform(()=>copy(instructions))}>Copy code &amp; link</button>
      </div>
      <p>Send the code and link directly to <strong>{value.email}</strong>. They choose their own password and join your company. Save these details before leaving this screen. Creating a new code replaces the previous one.</p>
    </>}
  </section>;
}

function TeamMembers({ownerId,canIssueActivationCodes}) {
  const client = usePortalClient();
  const [version, refresh] = useState(0);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [link, setLink] = useState(null);
  const [activation,setActivation]=useState(null);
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
      setActivation(null);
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
    return perform(()=>{
      setActivation(null);
      return copyLinkValue({id:member.id,email:member.email,url:companyInvitationUrl(member.id)});
    });
  }
  function createLink(address,fromInput=false) {
    return perform(async()=>{
      const mailbox=address.trim().toLowerCase();
      setLink(null);
      setActivation(null);
      const result=await api(client,'team/link',{ownerId,email:mailbox});
      if(!active.current) return '';
      const url=companyInvitationUrl(result.id);
      if(result.url!==url || result.email!==mailbox) throw Error('Could not verify this invitation link. Refresh the team list.');
      if(fromInput) setEmail('');
      return copyLinkValue({id:result.id,email:mailbox,url});
    });
  }
  function createActivation(address,fromInput=false){
    if(!canIssueActivationCodes)return;
    return perform(async()=>{
      const mailbox=address.trim().toLowerCase();
      setLink(null);setActivation(null);
      const result=await api(client,'team/code',{ownerId,email:mailbox});
      if(!active.current)return '';
      const code=typeof result.code==='string'?result.code.replace(/[\s-]/g,'').toUpperCase():'';
      const activationUrl=companyInvitationUrl(result.id)+'&activate=1';
      if(result.email!==mailbox||result.activationUrl!==activationUrl||!Number.isFinite(Date.parse(result.expiresAt))
          ||! /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{12}$/.test(code))
        throw Error('Could not verify the activation details. Refresh the team list and create a new code.');
      setActivation({id:result.id,email:mailbox,code:code.match(/.{4}/g).join('-'),expiresAt:result.expiresAt,activationUrl});
      if(fromInput)setEmail('');
      return 'Activation code ready for '+mailbox+'. Share the code and link directly with them.';
    });
  }
  return <div className={styles.body}>
    <form onSubmit={e => {
      e.preventDefault();
      if(e.nativeEvent.submitter?.value==='email') void invite(email.trim(),true);
      else if(e.nativeEvent.submitter?.value==='link'||!canIssueActivationCodes)void createLink(email.trim(),true);
      else void createActivation(email.trim(),true);
    }}>
      <label>Employee email<input type="email" required autoCapitalize="none" autoCorrect="off" spellCheck="false"
        value={email} maxLength={254} onChange={e => {setEmail(e.target.value);setLink(null);setActivation(null);}} disabled={busy}/></label>
      <p>A Company Admin can manage your drivers, loads, documents, payments, settlements and team access.</p>
      <div className={styles.actions}>
        {canIssueActivationCodes&&<button type="submit" value="code" disabled={busy||!email.trim()}>Create activation code</button>}
        <button type="submit" value="link" disabled={busy || !email.trim()}>Create invitation link</button>
        <button type="submit" value="email" disabled={busy || !email.trim()}>Send full-access invitation by email</button>
      </div>
    </form>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    {activation&&<ActivationCode key={activation.id+'-'+activation.expiresAt} value={activation} busy={busy} perform={perform}/>}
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
          {canIssueActivationCodes&&<button type="button" disabled={busy} onClick={()=>createActivation(member.email)}>Create activation code</button>}
          <button type="button" disabled={busy} onClick={()=>member.status==='pending'?copyExisting(member):createLink(member.email)}>
            {member.status==='pending'?'Copy Invitation Link':'Renew invitation link'}
          </button>
          <button type="button" disabled={busy} onClick={() => invite(member.email)}>Resend invitation by email</button>
        </div>}
        {['active','accepted','pending'].includes(member.status) && (confirm===member.id ? <div>
          <p>{member.status==='pending'?'Cancel this invitation?':'Remove company access for '+member.email+'?'}</p>
          <button type="button" disabled={busy} onClick={() => perform(async () => {
            await rpc(client, 'rr_company_revoke_admin', {p_owner:ownerId,p_invite_id:member.id});
            setLink(null);setActivation(null);
            return 'Access removed for '+member.email+'.';
          })}>Confirm</button> <button type="button" disabled={busy} onClick={() => setConfirm(null)}>Keep</button>
        </div> : <button type="button" disabled={busy} onClick={() => setConfirm(member.id)}>{member.status==='pending'?'Cancel invitation':'Remove access'}</button>)}
      </div>)}
    </div>}</ReadState>
  </div>;
}
export default function TeamAccess({ownerId,canIssueActivationCodes=false}) {
  const [open, setOpen] = useState(false);
  if (!ownerId) return null;
  return <details className={styles.team} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Team &amp; access</summary>
    {open && <TeamMembers key={ownerId} ownerId={ownerId} canIssueActivationCodes={canIssueActivationCodes}/>}
  </details>;
}
