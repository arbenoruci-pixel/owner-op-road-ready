import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {assertActiveDevice, deviceSessionStatus} from '../../../../lib/owner-op-cloud/deviceSessionV110463.js';
import {prepareUnsignedSignature, unsignedReviewEnvironment} from './unsignedReviewClient.js';
import {reviewSignatureAction} from './unsignedReviewLogic.js';
import {reviewUnsignedSelection} from './sign-action.js';
import UnsignedLogsScreen from './UnsignedLogsScreen.jsx';

export default function UnsignedSigningSession({state, currentBook, onSignDay, onSignAll, ...navigation}) {
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [fallback, setFallback] = useState(null);
  const anchor = useRef(null);
  const pending = useRef(null);
  const committing = useRef(false);

  function cancel(message) {
    if (!pending.current) return;
    pending.current.abort();
    pending.current = null;
    setBusy(false);
    setNotice(message);
  }

  useLayoutEffect(() => {
    setFallback(null);
    if (!committing.current) cancel('The logbook changed. Review the day and tap Sign again.');
  }, [state]);

  useEffect(() => {
    const pause = () => {
      setFallback(null);
      cancel('Review paused. Tap Sign when you return to the logbook.');
    };
    const visibility = () => { if (document.visibilityState !== 'visible') pause(); };
    const gateChanges = new MutationObserver(() => {
      if (anchor.current?.closest('[inert], [aria-hidden="true"]')) pause();
    });
    for (let node = anchor.current?.parentElement; node; node = node.parentElement) {
      gateChanges.observe(node, {attributes:true, attributeFilter:['inert', 'aria-hidden']});
    }
    window.addEventListener('offline', pause);
    window.addEventListener('pagehide', pause);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      pending.current?.abort();
      pending.current = null;
      gateChanges.disconnect();
      window.removeEventListener('offline', pause);
      window.removeEventListener('pagehide', pause);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  async function start(days, batch, onScreen = false) {
    if (pending.current || !days.length) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFallback(null);
    setNotice(batch ? 'Checking the selected log days…' : 'Checking ' + days[0] + '…');
    try {
      const result = await reviewUnsignedSelection({
        state, days, batch, signal:controller.signal, currentBook,
        interactive:() => navigator.onLine && document.visibilityState === 'visible' &&
          anchor.current?.isConnected && !anchor.current.closest('[inert], [aria-hidden="true"]'),
        currentDevice:deviceSessionStatus, verifyDevice:assertActiveDevice,
        prepare:onScreen ? prepareHere : prepareUnsignedSignature,
        offerLocalReview:!onScreen, environment:unsignedReviewEnvironment,
        confirm:message => window.confirm(message), alert:message => window.alert(message),
        commit:valid => {
          // Finish the existing React state writer while its request is current.
          let accepted = false;
          const allowed = () => { accepted = valid(); return accepted; };
          committing.current = true;
          try {
            flushSync(() => batch ? onSignAll(days, allowed) : onSignDay(days[0], allowed));
          } finally { committing.current = false; }
          if (!accepted) throw Error('The logbook changed. Review the day and tap Sign again.');
        },
      });
      if (pending.current === controller) {
        if (result?.retryHere) {
          setFallback({days, batch, valid:result.retryHere});
          setNotice('Background review is unavailable. Reviewing here may take longer.');
        } else setNotice('');
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setNotice(error?.message || 'Review could not finish. Tap Sign again or open the day to review it.');
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  async function prepareHere(book, days, {batch, signal}) {
    // This legacy synchronous path runs only after the driver selects it.
    await new Promise(resolve => window.setTimeout(resolve, 0));
    if (signal.aborted) throw Error('Review cancelled.');
    const environment = unsignedReviewEnvironment(book);
    return {...reviewSignatureAction(book, days, batch), environment};
  }

  const showingControls = busy || !!fallback;
  const signingReview = <div ref={anchor}>
    {notice && !showingControls && <span role="status">{notice}</span>}
  </div>;
  return <>
    <UnsignedLogsScreen {...navigation} state={state} signingBusy={busy} signingReview={signingReview}
      onSignDay={day => start([day], false)} onSignAll={days => start(days, true)}/>
    {showingControls && <aside aria-label="Log signature review" style={{
      position:'fixed', zIndex:60, left:'max(12px, env(safe-area-inset-left))',
      right:'max(12px, env(safe-area-inset-right))', bottom:'max(12px, env(safe-area-inset-bottom))',
      margin:'0 auto', maxWidth:480, display:'flex', alignItems:'center', flexWrap:'wrap',
      gap:8, padding:'8px 12px', border:'1px solid #cbd5e1', borderRadius:12,
      boxShadow:'0 2px 12px #172b4633', background:'#f4f7fb', color:'#172b46',
    }}>
      <span role="status" style={{flex:'1 1 140px'}}>{notice}</span>
      {fallback && <button type="button" style={{minHeight:44}} onClick={() => {
        if (fallback.valid()) void start(fallback.days, fallback.batch, true);
        else {setFallback(null); setNotice('The logbook changed. Review the day and tap Sign again.');}
      }}>Review on this screen</button>}
      <button type="button" style={{minHeight:44}} onClick={() => {
        if (busy) cancel('Review cancelled.');
        else {setNotice(''); setFallback(null);}
      }}>{busy ? 'Cancel review' : 'Dismiss'}</button>
    </aside>}
  </>;
}
