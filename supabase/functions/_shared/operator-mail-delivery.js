// Safe outbound policy for the consumer Outlook mailbox during AS(130) errors.
// Never interpret Graph 202 as transport delivery. This module makes no
// database changes, retries, or /send calls.
const graph='https://graph.microsoft.com/v1.0/me/messages';
const drafts='https://outlook.live.com/mail/0/drafts';
const safeId=value=>typeof value==='string'&&value.length>5&&value.length<=2048&&!/[\x00-\x20\x7f]/.test(value);
const address=x=>x?.emailAddress?.address?.trim().toLowerCase();
const recipients=x=>Array.isArray(x)?x.map(address):[];
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>Boolean(v)&&v===b[i]);
const validDraftUrl=value=>typeof value==='string'&&
  /^https:\/\/outlook\.(?:live|office|office365)\.com\//i.test(value);
export const mailDraftsHome=drafts;

// Explicit operator review of a new transport is required before enabling it.
// A configured value that is absent, misspelled, or unexpected fails closed.
export function outgoingMailMode(config){
  return config==='verified_graph_delivery'?'graph':config==='verified_resend_delivery'?'resend':'drafts';
}

export async function createVerifiedOfficeDraft(payload,token,request,{allowNoAttachments=false}={}){
  const body=typeof payload==='string'?JSON.parse(payload):payload;
  const message=body?.message;
  if(!token||!message||typeof message.subject!=='string'||!message.subject.trim()||
    !Array.isArray(message.attachments)||(!allowNoAttachments&&message.attachments.length<1)||message.attachments.length>20||
    !Array.isArray(message.toRecipients)||message.toRecipients.length!==1||
    !recipients(message.toRecipients)[0]||typeof message.body?.content!=='string'||
    message.body.contentType!=='Text'||message.attachments.some(a=>
      a?.['@odata.type']!=='#microsoft.graph.fileAttachment'||typeof a.name!=='string'||
      !a.name||typeof a.contentBytes!=='string'||!a.contentBytes))throw Error('invalid_draft');
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json',
    Prefer:'IdType="ImmutableId"'};
  const create=await request(graph,{method:'POST',headers,body:JSON.stringify(message)});
  if(create.status!==201)throw Error('draft_provider');
  const selected=await create.json();
  if(!safeId(selected?.id)||selected.isDraft!==true)throw Error('draft_uncertain');
  const selectedId=selected.id;
  const open=await request(graph+'/'+encodeURIComponent(selectedId)+
    '?$select=id,isDraft,subject,toRecipients,ccRecipients,bccRecipients,webLink',
    {headers:{Authorization:headers.Authorization,Prefer:headers.Prefer}});
  if(!open.ok)throw Error('draft_uncertain');
  const stored=await open.json();
  if(stored.id!==selectedId||stored.isDraft!==true||stored.subject!==message.subject||
    !same(recipients(stored.toRecipients),recipients(message.toRecipients))||
    !same(recipients(stored.ccRecipients),recipients(message.ccRecipients))||
    !same(recipients(stored.bccRecipients),recipients(message.bccRecipients)))throw Error('draft_uncertain');
  const attachments=await request(graph+'/'+encodeURIComponent(selectedId)+
    '/attachments?$select=name,contentType,isInline&$top=21',
    {headers:{Authorization:headers.Authorization,Prefer:headers.Prefer}});
  if(!attachments.ok)throw Error('draft_uncertain');
  const listed=await attachments.json();
  if(!Array.isArray(listed.value)||listed['@odata.nextLink']||listed.value.length!==message.attachments.length)
    throw Error('draft_uncertain');
  const expected=message.attachments.map(a=>a.name+'\u0000'+a.contentType).sort();
  const actual=listed.value.map(a=>a.isInline===true?'':a.name+'\u0000'+a.contentType).sort();
  if(!same(actual,expected))throw Error('draft_uncertain');
  return {status:'draft_ready',webLink:validDraftUrl(stored.webLink)?stored.webLink:drafts,
    attachmentCount:expected.length};
}
