// Native email handoff uses the prepared, reviewed PDF. It cannot submit an
// invoice, choose a mail account or mark anything as sent.
// Keep the checked, immutable packet available while someone reads the email
// instructions. The visible email panel renews this check before it expires
// and checks again whenever the app returns to the foreground.
export const invoiceEmailCheckMs=120000;
export const invoiceEmailBody='Please find the invoice, rate confirmation and signed delivery documents attached.\n\nNarta Express LLC';

export function canShareInvoiceFile(file,nav=globalThis.navigator){
  try{return Boolean(typeof nav?.share==='function'&&nav.canShare?.({files:[file]}));}
  catch{return false;}
}

export function invoiceEmailLink(packet){
  return 'mailto:'+packet.recipient+'?subject='+encodeURIComponent(packet.subject)+'&body='+encodeURIComponent(invoiceEmailBody);
}

export function invoiceEmailCheckValid(checkedUntil,now=Date.now()){
  return Number.isFinite(checkedUntil)&&checkedUntil>=now&&checkedUntil-now<=invoiceEmailCheckMs;
}

// Call directly from the final tap, after a separate current-document check.
// There is deliberately no async preparation before navigator.share().
export function openInvoiceEmail(packet,{checkedUntil,now=Date.now(),nav=globalThis.navigator}={}){
  if(!invoiceEmailCheckValid(checkedUntil,now))throw Error('review_expired');
  if(!canShareInvoiceFile(packet.file,nav))throw Error('file_share_unavailable');
  return nav.share({files:[packet.file],title:packet.subject,text:invoiceEmailBody});
}
