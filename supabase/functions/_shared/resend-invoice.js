// Safe single-recipient factoring email transport; server side only.
// A 200 response is a provider submission, NOT FirstLine receipt or funding.
export const firstLine='ffg@firstlinefundinggroup.com';
export const office='nartaexpress@hotmail.com';
export const from='docs@nartaexpress.com';
const api='https://api.resend.com/emails';
const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const providerId=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const emailTag=String.raw`^NEX-[A-Za-z0-9._-]{1,60}$`;
const bodyLimit=4*1024*1024;

export function invoiceResendPayload(message,credentials,number){
  if(credentials?.enabled!==true||credentials?.sender!==from||
      typeof credentials.key!=='string'||!/^re_[A-Za-z0-9_-]{12,}$/.test(credentials.key))
    throw Error('sender_not_ready');
  if(typeof number!=='string'||!new RegExp(emailTag).test(number))throw Error('invalid_invoice');
  if(message?.subject!==`Narta Express LLC | Invoice ${number} | Load ${number.slice(4)}`||
    message?.body?.contentType!=='Text'||typeof message.body.content!=='string'||
    message.body.content.length>12000||
    message?.toRecipients?.length!==1||
    message.toRecipients[0]?.emailAddress?.address?.toLowerCase()!==firstLine||
    !Array.isArray(message.attachments)||message.attachments.length!==1)throw Error('invalid_message');
  const a=message.attachments[0];
  if(a.name!==number+'.pdf'||a.contentType!=='application/pdf'||
      typeof a.contentBytes!=='string'||!a.contentBytes.startsWith('JVBERi0')||
      a.contentBytes.length>bodyLimit||!/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(a.contentBytes))
    throw Error('invalid_attachment');
  return Object.freeze({
    from:'Narta Express LLC <'+from+'>',to:[firstLine],cc:[office],reply_to:office,
    subject:message.subject,text:message.body.content,
    attachments:[{filename:a.name,content:a.contentBytes}],
  });
}

export async function submitFactoringInvoice(message,credentials,number,claimId,request){
  if(!uuid.test(claimId||''))throw Error('invalid_claim');
  const payload=invoiceResendPayload(message,credentials,number);
  const messageId=await submitPayload(payload,credentials,'narta-invoice:'+claimId,request);
  return {status:'submitted',messageId,recipient:firstLine};
}

async function submitPayload(payload,credentials,idempotencyKey,request){
  // Resend retains the result for the same key AND body for 24 hours.
  // Recover one lost response immediately, using identical serialized bytes.
  // This is scoped to this invocation; a later request never reopens a claim.
  // https://resend.com/docs/dashboard/emails/idempotency-keys
  const body=JSON.stringify(payload),started=Date.now();
  for(let attempt=0;attempt<2;attempt++){
    if(attempt&&Date.now()-started>60000)throw Error('uncertain_submission');
    let response;
    try{response=await request(api,{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+credentials.key,'Content-Type':'application/json',
        'Idempotency-Key':idempotencyKey},body});}
    catch{if(!attempt)continue;throw Error('uncertain_submission');}
    if(response.status!==200&&response.status!==201){
      // No immediate retry on auth, validation, conflict or throttling errors.
      // Respect Retry-After instead of shortening the provider's backoff.
      if(!attempt&&response.status>=500&&!response.headers?.get('Retry-After'))continue;
      const error=Error('provider_rejected');error.providerStatus=response.status;throw error;
    }
    let data;
    try{data=await response.json();}catch{if(!attempt)continue;throw Error('uncertain_submission');}
    if(providerId.test(data?.id||''))return data.id;
    if(attempt)throw Error('uncertain_submission');
  }
  throw Error('uncertain_submission');
}

// Separate idempotency namespace for a verified recovery of an already filed invoice.
export async function submitSavedFactoringInvoice({number,amountCents,pdf,rate},credentials,claimId,request){
  if(!uuid.test(claimId||'')||!Number.isSafeInteger(amountCents)||amountCents<=0)throw Error('invalid_claim');
  const total='$'+Math.floor(amountCents/100).toString()+'.'+String(amountCents%100).padStart(2,'0');
  const subject='Narta Express LLC | Invoice '+number+' | Load '+number.slice(4);
  const message={subject,toRecipients:[{emailAddress:{address:firstLine}}],
    body:{contentType:'Text',content:['Hello,','',
      'Please find the original invoice '+number+' for '+total+' and its supporting documents attached.',
      'The earlier email was returned undeliverable. This is the same invoice, not a new charge. Please process it only once.',
      ...(rate?['The updated signed Rate Confirmation is included as a separate attachment.']:[]),
      'Please confirm receipt.','','Thank you,','Narta Express LLC'].join('\n')},
    attachments:[{name:number+'.pdf',contentType:'application/pdf',contentBytes:pdf}]};
  const payload={...invoiceResendPayload(message,credentials,number)};
  if(rate!=null){
    if(typeof rate!=='string'||!rate.startsWith('JVBERi0')||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(rate)||
      pdf.length+rate.length>bodyLimit)throw Error('invalid_attachment');
    payload.attachments=[...payload.attachments,{filename:number+'-Updated-RateCon.pdf',content:rate}];
  }
  const messageId=await submitPayload(payload,credentials,'narta-invoice-resend:'+claimId,request);
  return {status:'submitted',messageId,recipient:firstLine};
}
