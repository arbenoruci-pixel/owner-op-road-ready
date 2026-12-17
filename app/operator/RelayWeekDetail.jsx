'use client';

import {RelayReview} from './RelayReview.jsx';
import React, {useEffect, useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {SavedRelayLoads} from './RelayImport.jsx';
import {money} from './Step3Workspace.jsx';
import PayPdfViewer, {loadPayPdf} from './PayPdfViewer.jsx';
import {isSettlementDraft} from './relayPayPeriod.js';
import {readRelayDraft} from './relayDraftBreakdown.js';
import RelayDraftCosts from './RelayDraftCosts.jsx';
import css from './relayWeekDetail.module.css';

function RelayDetail({period,operatorId,review,companyCosts=false,driverName,editCosts=false,onCostsSaved}) {
  const {draft,report,invoiceId,grossCents,netCents} = period;
  const client = usePortalClient();
  const documentId = draft?.id;
  const [blob, setBlob] = useState(null);
  const [breakdown, setBreakdown] = useState(null);
  const [editFromPdf,setEditFromPdf] = useState(false);
  useEffect(() => {
    if (!documentId) return;
    let active = true;
    async function read() {
      const original = await loadPayPdf(client, operatorId, documentId);
      if (!active) return;
      setBlob(original);
      const amounts = await readRelayDraft(original, {invoiceId,grossCents,netCents});
      if (active) setBreakdown(amounts);
    }
    // Older or image-only drafts can still be opened in full below.
    read().catch(() => {});
    return () => { active = false; };
  }, [client, operatorId, documentId, invoiceId, grossCents, netCents]);

  const gross = breakdown?.gross ?? grossCents;
  const net = breakdown?.net ?? netCents;
  const rows = [];
  if (gross != null) rows.push(['Gross', gross]);
  if (breakdown) rows.push([breakdown.feeLabel, breakdown.fee], ['Insurance', breakdown.insurance], ['ELD', breakdown.eld]);
  if (breakdown?.recovery) rows.push(['Duplicate payment recovery', breakdown.recovery]);
  if (breakdown?.extras) rows.push(...breakdown.extras.map(row=>[row.label,row.cents]));
  return <section className={css.detail} aria-label="Amazon Relay settlement">
    <p className={css.source}>Amazon Relay</p>
    {net != null && <div className={css.hero}>
      <span>{draft ? isSettlementDraft(draft) ? 'Estimated driver pay' : 'Statement amount' : 'Reported net'}</span>
      <strong>{money(net)}</strong>
      {draft && <small>{isSettlementDraft(draft) ? 'Draft' : 'Statement ready'}</small>}
    </div>}
    {rows.length > 0 && <dl className={css.breakdown}>{rows.map(([label, amount],index) =>
      <div key={label+'-'+index}><dt>{label}</dt><dd>{money(amount).replace(/^-/, '−')}</dd></div>
    )}</dl>}
    {draft && review && <RelayReview review={review} net={net} driverName={driverName} company={companyCosts}/>}
    {companyCosts && draft && <RelayDraftCosts operatorId={operatorId} reportId={report.id} driverName={driverName}
      open={editCosts || editFromPdf} onSaved={onCostsSaved}/>}
    {draft && <PayPdfViewer operatorId={operatorId} documentId={draft.id} cachedBlob={blob} className={css.primary}
      editDraftCosts={companyCosts?()=>setEditFromPdf(true):undefined}/>}
    <SavedRelayLoads operatorId={operatorId} period={period}/>
    <PayPdfViewer operatorId={operatorId} documentId={report.id}
      label="Open Amazon report" heading="Amazon report" className={draft ? css.secondary : css.primary}/>
  </section>;
}

export default function RelayWeekDetail(props) {
  const {period,operatorId} = props;
  return <RelayDetail key={[operatorId,period.report.id,period.draft?.id,period.grossCents,period.netCents].join('/')} {...props}/>;
}
