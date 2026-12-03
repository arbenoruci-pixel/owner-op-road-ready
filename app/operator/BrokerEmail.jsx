'use client';

import React, {useState} from 'react';
import {brokerEmail} from './stopGuide.js';
import css from './step3.module.css';

const email = /^[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const oneLine = value => String(value || '').replace(/[\x00-\x1f\x7f]+/g,' ').trim();

export function brokerMessageHref(recipient,load,stop,label) {
  const address = String(recipient || '').trim();
  if (!email.test(address)) return '';
  const number = oneLine(load.load_number);
  const phase = oneLine(label) || (stop.kind === 'pickup' ? 'Pickup' : 'Delivery');
  const site = oneLine(stop.place || stop.address);
  const subject = [number && 'Load #' + number,phase,site].filter(Boolean).join(' · ');
  const body = ['Hello,',
    'I’m contacting you about ' + phase.toLowerCase() + (site ? ' at ' + site : '') +
    (number ? ' for load #' + number : '') + '.', 'Thank you.'].join('\r\n\r\n');
  return 'mailto:' + encodeURIComponent(address).replace('%40','@') +
    '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
}

function Envelope() {
  return <svg width="17" height="17" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>;
}

export default function BrokerEmail({load,stop,label}) {
  const [entry,setEntry] = useState('');
  const assigned = brokerEmail(load);
  const direct = brokerMessageHref(assigned,load,stop,label);
  if (direct) return <a className={css.callBroker} href={direct} title={assigned}><Envelope/> Email broker</a>;
  const draft = brokerMessageHref(entry,load,stop,label);
  return <details className={css.callOptions}>
    <summary className={css.callBroker}><Envelope/> Email broker</summary>
    <div className={css.callFields}>
      <label>Confirmed broker email<input type="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        value={entry} placeholder="Enter the broker’s email" onChange={e => setEntry(e.target.value)}/></label>
      {draft ? <a className={css.callBroker} href={draft}><Envelope/> Open in Mail</a> :
        <small>{entry.trim() ? 'Enter one complete email address.' : 'Use the confirmed contact for this load.'}</small>}
    </div>
  </details>;
}
