import React from 'react';
import s from './companyInbox.module.css';

function guidance(item){
  switch(item.kind){
    case 'appointment':
      return 'No arrival is recorded for this appointment. Check with the driver. If the schedule changed, update it in Edit load.';
    case 'missing-bol':
      return 'No bill of lading is linked to this pickup. Check the pickup files above, then add the BOL or correct the file type.';
    case 'missing-pod':
      return 'This delivery needs a signed POD. Check the other stops first. Move a misplaced POD here or ask the driver for the correct copy.';
    case 'review-pod':
      return item.target==='invoice'?
        'Match each signed POD to its delivery. Check the delivery count and any corrections before using the invoice.':
        'A POD could not be matched to a delivery. Open the file, then check which stop it belongs to under Stops.';
    case 'invoice-delivery':
      return 'The invoice exists, but the email failed. Check the recipient and delivery history before resending the existing invoice.';
    case 'invoice':
      return 'The draft is ready. Check the amount, recipient and documents, then send it from the invoice screen.';
    case 'settlement':
      return 'This week is still a draft. If you already paid the driver, record it with Mark as Paid. Opening receipts is optional.';
    default:
      return [item.owner,item.action].filter(Boolean).join(' · ');
  }
}

export default function CompanyIssueHelp({item}){
  if(!item)return null;
  const next=guidance(item);
  if(!next)return null;
  return <aside className={s.issueHelp} aria-label="About this alert">
    <strong>{item.title} · {item.loadNumber?'#'+item.loadNumber:item.driverName}</strong>
    <span>{item.detail}</span>
    <span>{next}</span>
  </aside>;
}
