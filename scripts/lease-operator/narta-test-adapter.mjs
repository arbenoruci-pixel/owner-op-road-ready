// Synthetic fixture adapter: assert new Resend payloads while keeping original
// Graph-format assertions for document bytes, recipients and claim state.
export const domainGrant={enabled:true,sender:'docs@nartaexpress.com',key:'re_synthetic_sender_key_123456789'};
export const resendUrl='https://api.resend.com/emails';
const contact=address=>({emailAddress:{address}});
export function legacyRecord(payload){
 return {message:{
   subject:payload.subject,
   body:{contentType:'Text',content:payload.text},
   toRecipients:payload.to.map(contact),
   ...(payload.cc?{ccRecipients:payload.cc.map(contact)}:{}),
   ...(payload.attachments?{attachments:payload.attachments.map(a=>({
     '@odata.type':'#microsoft.graph.fileAttachment',name:a.filename,contentBytes:a.content,
     contentType:a.filename.endsWith('.pdf')?'application/pdf':a.filename.endsWith('.jpg')?'image/jpeg':'image/png'
   }))}:{}),
   ...(payload.headers?{internetMessageHeaders:Object.entries(payload.headers).map(([name,value])=>({name,value}))}:{})
 },saveToSentItems:true};
}
export function providerReply(code=200,invalid=false){
 if(code!==200)return new Response(null,{status:code});
 return Response.json(invalid?{}:{id:crypto.randomUUID()},{status:200});
}
