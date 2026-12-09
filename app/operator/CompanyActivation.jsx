'use client';

import {useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {portalProject,portalPublicKey} from '../../lib/rr-lease/portal-project.js';
import styles from './operator.module.css';
import css from './companyActivation.module.css';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const alphabet=/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{12}$/;
const portal='https://owner-op-road-ready.vercel.app';

function inviteFromLink(value){
  try{
    const url=new URL(value);
    if(url.origin!==portal||url.pathname!=='/operator'||url.username||url.password||url.hash)return '';
    const id=url.searchParams.get('invite');
    return uuid.test(id||'')?id.toLowerCase():'';
  }catch{return '';}
}

export default function CompanyActivation({back,onSessionStarting}){
  const client=usePortalClient();
  const [inviteId,setInviteId]=useState('');
  const [invitationLink,setInvitationLink]=useState('');
  const [email,setEmail]=useState('');
  const [code,setCode]=useState('');
  const [password,setPassword]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [stage,setStage]=useState('activate');
  const operation=useRef(null),active=useRef(true),issuedSession=useRef(null),needsPassword=useRef(false),recipientId=useRef('');
  useEffect(()=>{
    active.current=true;
    const id=new URLSearchParams(window.location.search).get('invite');
    if(uuid.test(id||''))setInviteId(id.toLowerCase());
    return()=>{active.current=false;operation.current?.abort();issuedSession.current=null;};
  },[]);

  function passwordValid(){
    if([...password].length<12){setError('Choose a password with at least 12 characters.');return false;}
    if(new TextEncoder().encode(password).byteLength>72){setError('This password is too long. Shorten it and try again.');return false;}
    if(password!==confirmation){setError('The passwords do not match. Enter them again.');return false;}
    return true;
  }
  async function openSession(){
    onSessionStarting?.();
    setStage('opening');
    try{
      const {data,error:sessionError}=await client.auth.setSession(issuedSession.current);
      if(sessionError||!data?.user?.id||data.user.email?.toLowerCase()!==email.trim().toLowerCase())
        throw Error('Your invitation was activated, but this browser could not open your account. Try opening it again or sign in with the password you chose.');
      if(!active.current)return;
      recipientId.current=data.user.id;
      if(needsPassword.current){setStage('password');setError('');return;}
      issuedSession.current=null;
      window.location.replace('/operator?company=1');
    }catch(reason){
      if(active.current)setStage('session-error');
      throw reason;
    }
  }
  async function retrySession(){
    if(stage!=='session-error'||operation.current||!issuedSession.current)return;
    const controller=new AbortController();operation.current=controller;
    setBusy(true);setError('');
    try{await openSession();}
    catch(reason){if(active.current)setError(reason?.message||'Could not open your account. Try signing in with your password.');}
    finally{if(operation.current===controller)operation.current=null;if(active.current)setBusy(false);}
  }
  async function savePassword(event){
    event.preventDefault();
    if(stage!=='password'||operation.current)return;
    setError('');
    if(!passwordValid())return;
    const controller=new AbortController();operation.current=controller;
    setBusy(true);
    try{
      // Bind both verification and the update to the same captured token.
      // Another tab may change the singleton client's session while we wait.
      const saved=await client.auth.getSession();
      const snapshot=saved.data?.session;
      const token=snapshot?.access_token;
      if(saved.error||snapshot?.user?.id!==recipientId.current||typeof token!=='string'||!token){
        setPassword('');setConfirmation('');setStage('session-error');
        throw Error('Your sign-in changed. Open your account again before setting the password.');
      }
      const current=await client.auth.getUser(token);
      controller.signal.throwIfAborted();
      if(current.error||current.data?.user?.id!==recipientId.current){
        setPassword('');setConfirmation('');setStage('session-error');
        throw Error('Your sign-in changed. Open your account again before setting the password.');
      }
      const response=await fetch(portalProject+'/auth/v1/user',{
        method:'PUT',headers:{apikey:portalPublicKey,Authorization:'Bearer '+token,'Content-Type':'application/json'},
        cache:'no-store',body:JSON.stringify({password}),signal:controller.signal,
      });
      const result=await response.json().catch(()=>null);
      controller.signal.throwIfAborted();
      if(!response.ok||result?.id!==recipientId.current){
        const message=result?.msg||result?.message||result?.error_description;
        throw Error(typeof message==='string'?message.slice(0,240):'Could not save this password. Choose another password and try again.');
      }
      needsPassword.current=false;
      const latest=await client.auth.getSession();
      controller.signal.throwIfAborted();
      if(latest.error||latest.data?.session?.user?.id!==recipientId.current){
        setPassword('');setConfirmation('');setStage('session-error');
        throw Error('Your password was saved. Open your account again to continue.');
      }
      setPassword('');setConfirmation('');issuedSession.current=null;
      window.location.replace('/operator?company=1');
    }catch(reason){if(active.current&&reason?.name!=='AbortError')setError(reason?.message||'Could not save your password. Check your connection and try again.');}
    finally{if(operation.current===controller)operation.current=null;if(active.current)setBusy(false);}
  }
  async function leave(usePassword=false){
    if(busy)return;
    setBusy(true);setError('');
    try{await back(usePassword);}
    catch(reason){if(active.current)setError(reason?.message||'Could not return to sign-in. Try again.');}
    finally{if(active.current)setBusy(false);}
  }
  async function activate(event){
    event.preventDefault();
    if(stage!=='activate'||operation.current)return;
    setError('');
    const id=inviteId||inviteFromLink(invitationLink.trim());
    const normalized=code.replace(/[\s-]/g,'').toUpperCase();
    if(!id){setError('Open or paste the invitation link shared by your company.');return;}
    if(!alphabet.test(normalized)){setError('Enter all 12 letters and numbers from your activation code.');return;}
    if(!passwordValid())return;
    const controller=new AbortController();
    operation.current=controller;setBusy(true);
    try{
      const response=await fetch('/api/operator/team/activate',{
        method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',credentials:'same-origin',
        body:JSON.stringify({inviteId:id,email:email.trim().toLowerCase(),code:normalized,password}),signal:controller.signal,
      });
      const result=await response.json().catch(()=>null);
      controller.signal.throwIfAborted();
      if(!response.ok)throw Error(typeof result?.error==='string'?result.error.slice(0,240):'Activation could not be completed. Check your code or ask your company for a new one.');
      const session=result?.session;
      setCode('');setPassword('');setConfirmation('');
      if(typeof session?.access_token!=='string'||!session.access_token||typeof session.refresh_token!=='string'||!session.refresh_token){
        setStage('session-error');
        throw Error('Your account could not be opened. Try signing in with your email and the password you chose.');
      }
      // The code has been consumed. Every recovery action uses this session and
      // never submits another activation request or reuses the code.
      issuedSession.current={access_token:session.access_token,refresh_token:session.refresh_token};
      needsPassword.current=result.needsPasswordSetup===true;
      await openSession();
    }catch(reason){
      if(active.current&&reason?.name!=='AbortError')setError(reason?.message||'Could not reach MyLoad. Check your connection and try again.');
    }finally{
      if(operation.current===controller)operation.current=null;
      if(active.current)setBusy(false);
    }
  }

  return <section className={styles.signin} aria-label="Activate company invitation">
    <div className={styles.cover}><h1>{stage==='password'?'Set your password':'Activate your company access'}</h1></div>
    <form className={styles.form+' '+css.form} onSubmit={stage==='password'?savePassword:activate} data-operator-update-pending="true">
      {stage==='opening'?<p role="status">Opening your account…</p>:stage==='session-error'?<>
        <button className={styles.primary} type="button" disabled={busy||!issuedSession.current} onClick={retrySession}>Try opening account again</button>
        <button className={styles.link} type="button" disabled={busy} onClick={()=>leave(true)}>Use my password</button>
      </>:<>
      {stage==='password'?<p role="status">Your invitation is accepted. Choose another password to finish setting up your account.</p>:
        <p>Use the code shared directly by your company. Choose your own password for future sign-ins.</p>}
      {stage==='activate'&&!inviteId&&<label>Invitation link<input type="url" required autoComplete="off" spellCheck="false" disabled={busy}
        value={invitationLink} onChange={event=>setInvitationLink(event.target.value)} placeholder="Paste the link shared by your company"/></label>}
      <label>Invited email<input type="email" required autoComplete="email" autoCapitalize="none" spellCheck="false" maxLength={254} disabled={busy} readOnly={stage==='password'}
        value={email} onChange={event=>setEmail(event.target.value)}/></label>
      {stage==='activate'&&<label>Activation code<input className={css.code} type="text" required autoComplete="one-time-code" autoCapitalize="characters" spellCheck="false" maxLength={32} disabled={busy}
        value={code} onChange={event=>setCode(event.target.value)} placeholder="XXXX-XXXX-XXXX"/></label>}
      <label>New password<input type="password" required autoComplete="new-password" minLength={12} maxLength={72} disabled={busy}
        value={password} onChange={event=>setPassword(event.target.value)}/></label>
      <small>At least 12 characters. Use a password only you know.</small>
      <label>Confirm new password<input type="password" required autoComplete="new-password" minLength={12} maxLength={72} disabled={busy}
        value={confirmation} onChange={event=>setConfirmation(event.target.value)}/></label>
      {stage==='activate'&&<p>By activating, you accept the company invitation and Company Admin access to loads, documents, payments and team access.</p>}
      <button className={styles.primary} type="submit" disabled={busy}>{busy?(stage==='password'?'Saving…':'Activating…'):stage==='password'?'Save password and open company':'Activate and join company'}</button>
      <button className={styles.link} type="button" disabled={busy} onClick={()=>leave(false)}>{stage==='password'?'Sign out':'Back to sign in'}</button>
      </>}
      {error&&<p role="alert">{error}</p>}
    </form>
  </section>;
}
