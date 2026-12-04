'use client';
import React, {useState} from 'react';
import {allRows} from './portalData.js';
import {relayPayPeriods} from './relayPayPeriod.js';
import {money, useRead} from './Step3Workspace.jsx';
import css from './payWallet.module.css';

function readMarkers(storageKey) {
  try { return JSON.parse(localStorage.getItem(storageKey)) || {}; }
  catch { return {}; }
}

export function usePayInboxNavigation(viewerId,operatorId) {
  const [selectedWeek, setWeek] = useState(null);
  const storageKey = 'roadready.pay.read.' + viewerId + '.' + operatorId;
  const [seen, setSeen] = useState(() => readMarkers(storageKey));
  function openWeek(row) {
    if (row.version) {
      const next = {...readMarkers(storageKey), ...seen, [row.key]:row.version};
      setSeen(next);
      try { localStorage.setItem(storageKey,JSON.stringify(next)); } catch { /* Keep session read marks. */ }
    }
    setWeek(row.key);
    window.scrollTo(0,0);
  }
  return {selectedWeek,setWeek,seen,openWeek};
}

export function useRelayPayPeriods(client,operatorId,refresh) {
  return useRead(async () => {
    const docs = await allRows(() => client.from('rr_lease_wallet_documents')
      .select('id,title,slot_key,revision').eq('operator_id', operatorId).eq('category', 'other')
      .or('slot_key.like.relay.statement.%,slot_key.like.settlement.%')
      .eq('is_current', true).eq('is_ready', true).order('issued_on', {ascending:false}).order('id'));
    return relayPayPeriods(docs);
  }, [client, operatorId, refresh]);
}

export function PayInboxRows({rows,seen,openWeek}) {
  return <div className={css.inbox}>{rows.map(row => {
        const unread = seen[row.key] !== row.version;
        return <button type="button" className={css.inboxRow} key={row.key} data-unread={unread}
          aria-label={[unread && 'Unread',row.date,row.source,row.status,row.amount != null && money(row.amount)].filter(Boolean).join(', ')}
          onClick={() => openWeek(row)}>
          <span className={css.dot} aria-hidden="true">{unread ? '●' : ''}</span>
          <span className={css.rowText}><strong>{row.date}</strong><small>{[row.source,row.status].filter(Boolean).join(' · ')}</small></span>
          {row.amount != null && <b>{money(row.amount)}</b>}<span aria-hidden="true" className={css.chevron}>›</span>
        </button>;
      })}</div>;
}
