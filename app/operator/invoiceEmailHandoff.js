// Native email handoff uses the prepared, reviewed PDF. It cannot submit an
// invoice, choose a mail account or mark anything as sent.
export const invoiceEmailCheckMs=15000;
export const invoiceEmailBody='Please find the invoice, rate confirmation and signed delivery documents attached.\n\nNarta Express LLC';

export function canShareInvoiceFile(file,nav=globalThis.navigator){
  try{return Boolean(typeof nav?.share==='function'&&nav.canShare?.({files:[file]}));}
  catch{return false;}
}

export function invoiceEmailLink(packet){
  return 'mailto:'+packet.recipient+'?subject='+encodeURIComponent(packet.subject)+'&body='+encodeURIComponent(invoiceEmailBody);
}

// Call directly from the final tap, after a separate current-document check.
// There is deliberately no async preparation before navigator.share().
export function openInvoiceEmail(packet,{checkedUntil,now=Date.now(),nav=globalThis.navigator}={}){
  if(!Number.isFinite(checkedUntil)||checkedUntil<now||checkedUntil-now>invoiceEmailCheckMs)
    throw Error('review_expired');
  if(!canShareInvoiceFile(packet.file,nav))throw Error('file_share_unavailable');
  return nav.share({files:[packet.file],title:packet.subject,text:invoiceEmailBody});
}
