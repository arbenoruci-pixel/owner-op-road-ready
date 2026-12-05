'use client';
import React, {useRef, useState} from 'react';
import Link from 'next/link.js';
import {useRouter} from 'next/navigation.js';
import {syncReturnIssue, verifyRecoveryHandoff} from './recoveryHandoff.js';

const destination = '/logbook-recovery#confirmed-duty';

async function currentBookSaved() {
  const [{APP_STATE_KEY, flushAppSnapshots}, {getOwnerOpDb}, {same}] = await Promise.all([
    import('../../../../lib/local-db/appState.js'),
    import('../../../../lib/local-db/dexie.js'),
    import('../../../../lib/owner-op-cloud/accountCoreV110455.js')
  ]);
  return verifyRecoveryHandoff({
    currentState: () => window.__rrAccountState?.(),
    flush: flushAppSnapshots,
    readSaved: async () => (await getOwnerOpDb()?.app_snapshots.get(APP_STATE_KEY))?.state,
    equal: same,
  });
}

export function RecoverySyncReturn() {
  const router=useRouter();
  const control=useRef(null), checking=useRef(false);
  const [message,setMessage]=useState('');
  async function open() {
    if(checking.current) return;
    checking.current=true;
    try {
      const issue=syncReturnIssue(window.__rrAccountState?.());
      if(issue) {setMessage(issue);return;}
      setMessage('Po kontrollohet ruajtja në telefon…');
      if(!await currentBookSaved()) throw Error('Unverified snapshot');
      if(!control.current?.isConnected) return;
      const latest=syncReturnIssue(window.__rrAccountState?.());
      if(latest) {setMessage(latest);return;}
      router.push(destination);
    } catch {
      if(control.current) setMessage('Ruajtja në telefon s’u konfirmua. Provo përsëri.');
    } finally {
      checking.current=false;
    }
  }
  return <>
    <button type="button" ref={control} onClick={open} lang="sq">Kthehu te korrigjimet e logbook-ut</button>
    {message && <span role="status" lang="sq">{message}</span>}
  </>;
}

export default function RecoveryLink() {
  const [message, setMessage] = useState('');
  const checking = useRef(false);
  const verified = useRef(false);
  const link = useRef(null);

  async function open(event) {
    if (verified.current || event.defaultPrevented || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (checking.current) return;
    checking.current = true;
    setMessage('Po kontrollohet ruajtja në telefon…');
    try {
      if (!await currentBookSaved()) throw Error('Unverified snapshot');
      if (!link.current?.isConnected) return;
      // Let Next handle this same-tab transition and unmount the shared editor
      // normally. The first activation waited for the original phone snapshot.
      verified.current = true;
      link.current.click();
      setMessage('');
    } catch {
      if (link.current) setMessage('Ruajtja në telefon s’u konfirmua. Provo përsëri.');
    } finally {
      verified.current = false;
      checking.current = false;
    }
  }

  return <>
    <Link ref={link} href={destination} prefetch={false} onClick={open}
      style={{display:'inline-flex',alignItems:'center',minHeight:44,padding:'0 12px',
        fontWeight:700,textDecoration:'underline'}} lang="sq">Rregullo ndërprerjet</Link>
    {message && <span role="status" lang="sq">{message}</span>}
  </>;
}
