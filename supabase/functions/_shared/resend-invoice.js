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

// Owner's isolated Echo test. Recipient is fixed to the previously verified
// Gmail address and cannot be supplied by a browser or a load.
export const invoiceTestRecipient='arbenoruci@gmail.com';
export async function submitEchoInvoiceTest(message,credentials,digest,request){
  if(!/^[a-f0-9]{64}$/.test(digest||''))throw Error('invalid_test');
  const original=invoiceResendPayload(message,credentials,'NEX-70299718');
  const {cc,...copy}=original;
  const payload={...copy,to:[invoiceTestRecipient],subject:'[TEST] '+copy.subject,
    text:'TEST ONLY - NOT FOR PAYMENT OR FACTORING.\n\n'+copy.text,
    attachments:copy.attachments.map(a=>({...a,filename:'TEST-'+a.filename}))};
  const messageId=await submitPayload(payload,credentials,'narta-invoice-test:'+digest,request);
  return {status:'submitted',messageId,recipient:invoiceTestRecipient};
}

async function submitPayload(payload,credentials,idempotencyKey,request){
  let response;
  try{response=await request(api,{method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+credentials.key,'Content-Type':'application/json',
      'Idempotency-Key':idempotencyKey},
    body:JSON.stringify(payload)});}
  catch{throw Error('uncertain_submission');}
  if(response.status!==200&&response.status!==201)
    throw Error('provider_rejected');
  let data;
  try{data=await response.json();}catch{throw Error('uncertain_submission');}
  if(!providerId.test(data?.id||''))throw Error('uncertain_submission');
  return data.id;
}
