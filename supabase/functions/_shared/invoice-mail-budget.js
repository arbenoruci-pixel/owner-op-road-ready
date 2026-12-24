// Resend imposes 40 MB on the encoded email, not the raw attachment.
// Allow for MIME lines (76 columns + CRLF) and the fixed message and headers.
// Apply this before claiming an invoice, never split the bill across emails.
export const messageBytes=40_000_000;
export const attachmentChars=76*Math.floor((messageBytes-32*1024)/78);
export const mailLimit=3*(attachmentChars/4);

// Validate the alphabet without a repeated capture per quartet. V8 can
// exhaust its regexp stack on real scans with a nested base64 pattern.
export function isPdfBase64(text){
  return typeof text==='string'&&text.startsWith('JVBERi0')&&text.length<=attachmentChars&&
    text.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(text);
}
export function base64Pdf(bytes){
  if(typeof bytes.toBase64==='function')return bytes.toBase64();
  const parts=[];
  // Complete triples prevent padding inside the encoded file.
  for(let i=0;i<bytes.length;i+=24576)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
  return parts.join('');
}
