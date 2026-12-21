'use client';
import React, {useState} from 'react';
import {allRows} from './portalData.js';
import {chicagoDay} from './financials.js';
import {relayPayPeriods} from './relayPayPeriod.js';
import {money, useRead} from './Step3Workspace.jsx';
import css from './payWallet.module.css';

function readMarkers(storageKey) {
  try { return JSON.parse(localStorage.getItem(storageKey)) || {}; }
  catch { return {}; }
}

export function usePayInboxNavigation(viewerId,operatorId) {
  const [selectedWeek, setWeek] = useState(null);
  const [document, setDocument] = useState(null);
  const storageKey = 'roadready.pay.read.' + viewerId + '.' + operatorId;
  const [seen, setSeen] = useState(() => readMarkers(storageKey));
  function openWeek(row, document = null) {
    if (row.version) {
      const next = {...readMarkers(storageKey), ...seen, [row.key]:row.version};
      setSeen(next);
      try { localStorage.setItem(storageKey,JSON.stringify(next)); } catch { /* Keep session read marks. */ }
    }
    setDocument(document);
    setWeek(row.key);
    window.scrollTo(0,0);
  }
  function back() { setWeek(null); setDocument(null); }
  return {selectedWeek,setWeek,seen,openWeek,document,back,showDetails:() => setDocument(null)};
}

export function useRelayPayPeriods(client,operatorId,refresh) {
  return useRead(async () => {
    const docs = await allRows(() => client.from('rr_lease_wallet_documents')
      .select('id,title,slot_key,revision,file_name').eq('operator_id', operatorId).eq('category', 'other')
      .or('slot_key.like.relay.statement.%,slot_key.like.settlement.%')
      .eq('is_current', true).eq('is_ready', true).eq('mime_type','application/pdf').order('issued_on', {ascending:false}).order('id'));
    return {periods:relayPayPeriods(docs), originals:docs};
  }, [client, operatorId, refresh]);
}

function DocumentIcon() {
  return <svg className={css.statementIcon} viewBox="0 0 20 22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="M4 2h8l4 4v14H4zM11 2v5h5M7 11h6M7 15h5"/>
  </svg>;
}

export function PayInboxRows({rows,seen,openWeek,children,showCount=false,quickPaid=false}) {
  const today = chicagoDay();
  const current = rows.find(row => row.start <= today && today <= row.end && (row.status === 'Draft' || row.officeDraft));
  const latest = quickPaid && rows.find(row => row.paidDate && (row.officePayment || row.openDocument));
  const history = rows.filter(row => row !== current && row !== latest);
  function rowButton(row, featured = false) {
    // An office receipt opens the frozen paid week, never its earlier draft.
    const target = row.officePayment ? {paidWeek:row.key} : row.openDocument;
    const unread = seen[row.key] !== row.version;
    const amount = row.amount != null && money(row.amount);
    const status = row.paidDate ? (row.markedPaid?'Marked paid ':'Paid ') + row.paidDate
      : row.source === 'Own truck' && row.status ? row.source + ' · ' + row.status
      : row.status || row.source;
    return <button type="button" key={row.key} className={featured ? css.currentDraft : css.inboxRow}
      data-unread={unread} aria-label={[unread && 'Unread',row===latest && 'Latest settlement',row.date,row.source,status,amount,target && 'View PDF'].filter(Boolean).join(', ')}
      aria-haspopup={target ? 'dialog' : undefined}
      onClick={() => openWeek(row,featured && !row.officeDraft ? null : target)}>
      {featured ? <>
        <span className={css.draftHead}><strong>{row.date}</strong><span>{row.status}</span></span>
        <span className={css.estimateLabel}>{row.amountLabel || 'Estimated payout'}</span>
        {amount && <strong className={css.draftAmount}>{amount}</strong>}
        <span className={css.draftFoot}><span>{row.loadCount != null ? row.loadCount + (Number(row.loadCount) === 1 ? ' load' : ' loads') : row.source}</span><span>{row.officeDraft ? 'View PDF' : 'View breakdown'} ›</span></span>
      </> : <>
        {row===latest && <span className={css.latestLabel}>Latest settlement <span>View PDF</span></span>}
        <span className={css.dot} aria-hidden="true">{unread ? '●' : ''}</span>
        <span className={css.rowText}><strong>{target && <DocumentIcon/>}{row.date}</strong>
          <small data-paid={Boolean(row.paidDate)}>{row.paidDate && '✓ '}{status}</small></span>
        {amount && <b>{amount}</b>}<span aria-hidden="true" className={css.chevron}>›</span>
      </>}
    </button>;
  }
  return <>
    {latest && <div className={css.inbox+' '+css.latestPaid}>{rowButton(latest)}</div>}
    {current && rowButton(current,true)}
    {(!latest || history.length>0) && <h3>Settlements{showCount && ' · '+rows.length}</h3>}
    {children}
    <div className={css.inbox}>{history.map(row => rowButton(row))}</div>
  </>;
}
