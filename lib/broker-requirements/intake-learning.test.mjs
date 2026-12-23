import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {firstlineSubject,firstlineMetadata,firstlineEvidence,runIntakeLearning} from '../../supabase/functions/_shared/intake-learning.js';
import {createBrokerMailbox,identifyBrokerMail} from '../../supabase/functions/_shared/broker-mail-match.js';
const addr=x=>({emailAddress:{address:x}});
const factor='ffg@firstlinefundinggroup.com',at='2026-12-13T12:55:55Z';
const mail={id:'factor-mail',subject:'Automatic reply: Narta Express LLC | Invoice NEX-1602505 | Load 1602505',from:addr(factor),sender:addr(factor),toRecipients:[addr('docs@nartaexpress.com')],receivedDateTime:at,isDraft:false,hasAttachments:false,internetMessageId:'<receipt@example.invalid>',uniqueBody:{contentType:'text',content:'Your invoices have been received.  Thank you!\n\nPlease consider using our FirstLine Mobile App.'},internetMessageHeaders:[{name:'In-Reply-To',value:'<original@example.invalid>'},{name:'Authentication-Results',value:'mx; dkim=pass; dmarc=pass action=none header.from=firstlinefundinggroup.com; spf=pass'}],webLink:'https://outlook.live.com/owa/?ItemID=example'};
// Public standard wording observed in seven FirstLine receipt messages. The
// source must still be complete Graph plain text, with exact known link targets.
const fullReceipt=`Your invoices have been received.  Thank you!

Please consider using our FirstLine Mobile
App or desktop login at
www.firstlinefundinggroup.com
for fast and easy invoice submission and credit checks.

For questions, please contact your personal Account Manager.

Our office hours are Monday – Friday 8:00 a.m. – 4:30 p.m. Central time.

FirstLine Funding Group
A division of First Bank & Trust
1108 S Washington Avenue | PO Box 328 | Madison, SD 57042
877.609.6717 (toll-free) | 605.427.4591 (local)
www.firstlinefundinggroup.com
`;
test('learned FirstLine receipt format requires verified metadata and unquoted current body',()=>{
 const m=firstlineMetadata(mail),e=firstlineEvidence(mail,m);
 assert.equal(m.invoiceNumber,'NEX-1602505');assert.equal(e.parentId,'<original@example.invalid>');assert.equal(e.loadHint,'1602505');assert.equal(e.authPass,true);
 assert.equal(firstlineMetadata({...mail,from:addr('spoof@example.invalid')}),null);
 assert.equal(firstlineMetadata({...mail,sender:addr('spoof@example.invalid')}),null);
 assert.equal(firstlineMetadata({...mail,toRecipients:[addr('other@example.invalid')]}),null);
 assert.equal(firstlineSubject('Automatic reply: Narta Express LLC | Invoice NEX-1602505 | Load 1602505 | 1 of 2'),null);
 assert.equal(firstlineEvidence({...mail,uniqueBody:{contentType:'text',content:'Forwarded message: Your invoices have been received. Thank you!'}},m),null);
 assert.equal(firstlineEvidence({...mail,uniqueBody:{contentType:'text',content:'Your invoices have been received. Thank you!'}},m).authPass,true);
 for(const suffix of ['However, this invoice has been rejected.','We did not receive the attachment.','Please send payment to a new account.','Forwarded message: Your invoices have been received. Thank you!']){
  assert.equal(firstlineEvidence({...mail,uniqueBody:{contentType:'text',content:'Your invoices have been received. Thank you!\n\n'+suffix}},m),null);
 }
 assert.equal(firstlineEvidence({...mail,internetMessageHeaders:[]},m).authPass,false);
 assert.equal(firstlineEvidence({...mail,internetMessageHeaders:mail.internetMessageHeaders.concat(mail.internetMessageHeaders)},m).parentId,null);
 assert.equal(firstlineEvidence({...mail,webLink:'https://outlook.live.com.evil.invalid/owa/'},m).webLink,null);
});
test('complete standard FirstLine footer accepts only exact observed wording and punctuation variants',()=>{
 const metadata=firstlineMetadata(mail);
 const evidence=content=>firstlineEvidence({...mail,uniqueBody:{contentType:'text',content}},metadata);
 for(const content of [fullReceipt,fullReceipt.replace(/\n/g,'\r\n\t'),fullReceipt.replace(/–/g,'-')]){
  const result=evidence(content);
  assert.equal(result.authPass,true);assert.equal(result.parentId,'<original@example.invalid>');
 }
 for(const content of [
  fullReceipt+'This invoice has been rejected.',
  fullReceipt+'The earlier receipt confirmation is withdrawn.',
  fullReceipt+'Please send payment to a new account.',
  fullReceipt+'An additional document is required.',
  fullReceipt+'Forwarded message: Your invoices have been received. Thank you!',
  'Forwarded message:\n'+fullReceipt,
  fullReceipt.replace('Thank you!','Thank you! However, the invoice is rejected.'),
  fullReceipt.replace('personal Account Manager.','personal Account Manager. Please change the payment account.'),
  fullReceipt.replace('877.609.6717','877.609.6718'),
  fullReceipt.replace(/www\.firstlinefundinggroup\.com/g,'www.firstlinefundinggroup.com.evil.invalid'),
  fullReceipt.replace('Mobile\nApp','Mobile App <https://www.bankeasy.com/unverified>'),
  fullReceipt.replace('Mobile\nApp','[Mobile App](https://www.bankeasy.com/unverified)'),
  fullReceipt.replace('FirstLine Funding Group','**FirstLine Funding Group**'),
  fullReceipt.replace('Thank you!','Thank you!\u200b')
 ])assert.equal(evidence(content),null);
 assert.equal(firstlineEvidence({...mail,uniqueBody:{contentType:'html',content:fullReceipt}},metadata),null);
});
test('known FirstLine footer links normalize only verified label and destination pairs',()=>{
 const metadata=firstlineMetadata(mail),evidence=content=>firstlineEvidence({...mail,uniqueBody:{contentType:'text',content}},metadata);
 const app='https://www.bankeasy.com/firstlinefunding-group/about-us/mobile-app',site='http://www.firstlinefundinggroup.com/';
 const safe=target=>'https://na01.safelinks.protection.outlook.com/?'+new URLSearchParams({url:target,data:'05|02|synthetic',sdata:'A'.repeat(43)+'=',reserved:'0'});
 const render=(format,wrapped=false)=>fullReceipt.replace('Mobile\nApp',format('Mobile App',wrapped?safe(app):app))
  .replace(/www\.firstlinefundinggroup\.com/g,label=>format(label,wrapped?safe(site):site));
 const formats=[(label,url)=>label+'<'+url+'>',(label,url)=>label+' ['+url+']',
  (label,url)=>'['+label+']('+url+')',(label,url)=>'[_'+label+'_]('+url+')'];
 for(const format of formats)for(const wrapped of [false,true]){
  const content=render(format,wrapped);
  assert.equal(evidence(content).authPass,true);
  for(const suffix of ['This invoice has been rejected.','Please change the payment account.','Funded amount: $1,000.00.',
   'Forwarded message: Your invoices have been received. Thank you!','An additional document is required.']){
   assert.equal(evidence(content+suffix),null);
  }
 }
 const invalidTargets=[app+'?payment=changed',app+'#rejected',app.replace('bankeasy.com','bankeasy.com.evil.invalid'),
  'https://attacker.invalid/',site,safe('https://attacker.invalid/'),safe(app)+'&extra=rejected',safe(app)+'&url='+encodeURIComponent(app),
  safe(app).replace('na01.safelinks','na02.safelinks'),safe(app).replace('https://','https://user@'),
  safe(app).replace('reserved=0','reserved=1'),safe(app).replace('sdata=','sdata=bad'),safe(app)+'#rejected'];
 for(const target of invalidTargets)for(const format of formats){
  assert.equal(evidence(fullReceipt.replace('Mobile\nApp',format('Mobile App',target))),null);
 }
 assert.equal(evidence(fullReceipt.replace(/www\.firstlinefundinggroup\.com/g,label=>label+'<'+site.replace('http:','https:')+'>')),null);
 assert.equal(evidence(fullReceipt.replace('Mobile\nApp','[Mobile App<'+app+'>]('+app+')')),null);
 assert.equal(evidence(fullReceipt.replace('Mobile\nApp','[Mobile App]('+app+')<'+app+'>')),null);
 assert.equal(evidence(render(formats[0],true).replace('personal Account Manager.','personal Account Manager. Pay a new account.')),null);
});
test('factor catch-up uses exact sender filter and reads only identified source',async()=>{
 const calls=[],source={...mail,uniqueBody:{contentType:'text',content:fullReceipt}};
 const reader=createBrokerMailbox({token:'synthetic',request:async(url,options)=>{calls.push([url,options]);return Response.json(new URL(url).pathname.endsWith('/factor-mail')?source:{value:[mail]});}});
 const rows=await reader.firstlineWindow('2026-12-13T00:00:00Z','2026-12-14T00:00:00Z');
 assert.equal(rows.length,1);assert.match(new URL(calls[0][0]).searchParams.get('$filter'),/ffg@firstlinefundinggroup.com/);
 assert.equal((await reader.firstlineSource(rows[0])).invoiceNumber,'NEX-1602505');assert.match(new URL(calls[1][0]).searchParams.get('$select'),/internetMessageHeaders/);
 assert.match(calls[1][1].headers.Prefer,/outlook.body-content-type="text"/);
 source.uniqueBody.content+='This invoice has been rejected.';
 assert.equal(await reader.firstlineSource(rows[0]),null);
});
test('intake preserves a separate cursor and hashes at most two bounded PDFs without any send',async()=>{
 const calls=[],files=[{id:'a',size:100},{id:'b',size:200},{id:'c',size:300}];let reads=0;
 await runIntakeLearning({lease:'synthetic',call:async(name,args)=>{calls.push([name,args]);if(name==='rr_firstline_window')return {from:at,through:at};if(name==='rr_firstline_pending')return [firstlineMetadata(mail)];if(name==='rr_rate_preflight_pending')return files;return true;},
 adapter:{firstlineWindow:async()=>[firstlineMetadata(mail)],firstlineSource:async()=>firstlineEvidence(mail,firstlineMetadata(mail))},intake:{read:async()=>{reads++;return {hash:'a'.repeat(64)}}}});
 assert.equal(reads,2);assert.equal(calls.filter(([n])=>n==='rr_rate_preflight_record').length,2);
 assert.equal(calls.filter(([n])=>n==='rr_firstline_record').length,1);
 assert.ok(calls.every(([n])=>!n.includes('send')&&!n.includes('paid')));
});

const office='nartaexpress@hotmail.com',docs='docs@nartaexpress.com';
const sentAt='2026-12-13T12:55:00Z',title=mail.subject.slice('Automatic reply: '.length);
const packet={id:'packet',name:'NEX-1602505.pdf',contentType:'application/pdf',isInline:false,'@odata.type':'#microsoft.graph.fileAttachment'};
const rate={...packet,id:'rate',name:'NEX-1602505-Updated-RateCon.pdf',contentType:'application/octet-stream'};
const body=id=>'%PDF-1.6 '+id+'\n%%EOF';
const sha=id=>createHash('sha256').update(body(id)).digest('hex');
async function readOriginal(opts={}){
 const sender=opts.outlook?office:docs;
 const parentId=opts.outlook?"<sent'id@outlook.com>":'<id@email.amazonses.com>';
 const receipt={...mail,toRecipients:[addr(sender)],internetMessageHeaders:[{name:'In-Reply-To',value:parentId},mail.internetMessageHeaders[1]],...opts.receipt};
 const original={id:'original',changeKey:'same',internetMessageId:parentId,from:addr(sender),sender:addr(sender),
  subject:title,toRecipients:[addr(factor)],ccRecipients:opts.outlook?[]:[addr(office)],bccRecipients:[],
  isDraft:false,hasAttachments:true,sentDateTime:sentAt,...opts.original};
 const calls=[];
 const reader=createBrokerMailbox({token:'synthetic',request:async(url,init)=>{
  const u=new URL(url);calls.push({u,init});
  if(u.pathname.endsWith('/factor-mail'))return Response.json(receipt);
  if(opts.throttled)return new Response(null,{status:429});
  if(u.pathname.endsWith('/messages'))return Response.json({value:[original],...opts.page});
  if(u.pathname.endsWith('/attachments'))return Response.json({value:[packet],...opts.files});
  if(u.pathname.endsWith('/$value'))return new Response(opts.bytes??body(u.pathname.split('/').at(-2)));
  return Response.json({id:'original',isDraft:false,changeKey:'same',...opts.current});
 }});
 const result=await reader.firstlineSource({...firstlineMetadata(receipt),verifySubmission:opts.verify??true});
 assert.ok(calls.every(({u,init})=>u.origin==='https://graph.microsoft.com'&&(init.method??'GET')==='GET'&&init.redirect==='error'));
 return {result,calls,parentId};
}
test('only an exact, stable office copy or Outlook original yields submission hashes',async()=>{
 for(const outlook of [true,false]){
  const {result,calls,parentId}=await readOriginal({outlook});
  assert.deepEqual(result.submission,{parentId,transport:outlook?'outlook':'domain',sentAt,packetSha256:sha('packet'),rateSha256:null});
  assert.equal(calls.length,5);
  const root='/v1.0/me/'+(outlook?'mailFolders/sentitems/messages':'messages');
  assert.equal(calls[1].u.pathname,root);
  assert.equal(calls[1].u.searchParams.get('$filter'),"internetMessageId eq '"+parentId.replaceAll("'","''")+"'");
  assert.equal(calls[1].u.searchParams.get('$top'),'2');
  assert.equal(calls[3].u.pathname,root+'/original/attachments/packet/$value');
  assert.ok(!JSON.stringify(result).includes('%PDF-'));
 }
 const pair=await readOriginal({files:{value:[rate,packet]}});
 assert.deepEqual(pair.result.submission,{parentId:pair.parentId,transport:'domain',sentAt,packetSha256:sha('packet'),rateSha256:sha('rate')});
});
test('invoice-first replies preserve the load suffix and require the exact Outlook submission',async()=>{
 const subject='Automatic reply: Invoice NEX-03-0123456 | Sample Transport, Inc. | Narta Express LLC | $2,000.00';
 const opts={outlook:true,receipt:{subject},original:{subject:subject.slice('Automatic reply: '.length)},
  files:{value:[{...packet,name:'NEX-03-0123456.pdf'}]}};
 const {result,calls}=await readOriginal(opts);
 assert.equal(result.invoiceNumber,'NEX-03-0123456');
 assert.equal(result.loadHint,'03-0123456');
 assert.equal(result.submission.transport,'outlook');
 assert.equal(result.submission.packetSha256,sha('packet'));
 assert.equal(calls[1].u.pathname,'/v1.0/me/mailFolders/sentitems/messages');
 for(const patch of [{outlook:false},{files:{value:[packet]}},{original:{subject:opts.original.subject.replace('2,000','2,001')}},
   {receipt:{subject,internetMessageHeaders:[]}}, {original:{toRecipients:[addr('other@example.invalid')]}}]){
  assert.equal((await readOriginal({...opts,...patch})).result.submission,null);
 }
 for(const bad of [subject+' | 1 of 2',subject.replace('Sample','1 of 2'),subject.replace('Sample','NEX-2'),
  subject.replace('Sample','Supplemental'),subject.replace('Narta Express LLC','Other Company'),
  subject.replace('$2,000.00','$20,00.00'),subject.replace('$2,000.00','Paid'),subject.replace('Automatic reply:','RE:'),
  subject.replace('Sample','Bad\nName'),'Automatic reply: NEX-03-0123456 — Supplemental return receipt — Narta Express LLC']){
  assert.equal(firstlineSubject(bad),null);
 }
});
test('disabled or unauthenticated receipts and noncanonical subjects never fetch the parent',async()=>{
 for(const opts of [{verify:false},{receipt:{internetMessageHeaders:[]}},
  {receipt:{internetMessageHeaders:[mail.internetMessageHeaders[1]]}},
  {receipt:{internetMessageHeaders:[{name:'In-Reply-To',value:'<id@email.amazonses.com>'}]}},
  {receipt:{subject:mail.subject.replace('Load 1602505','Load 1602506')}},
  {receipt:{subject:mail.subject.replace(' | Load 1602505','')}}]){
  const {calls,result}=await readOriginal(opts);
  assert.equal(calls.length,1);
  assert.equal(result.submission,opts.verify===false?undefined:null);
 }
});
test('ambiguous, changed, unavailable and mismatched originals retain the receipt without proof',async()=>{
 for(const opts of [{throttled:true},{page:{value:[]}},{page:{value:[{},{}]}},{page:{'@odata.nextLink':'https://invalid.example'}},
  ...[{id:'..'},{isDraft:true},{from:addr(office)},{sender:addr(office)},{ccRecipients:[]},{ccRecipients:[addr(office),addr(docs)]},
   {toRecipients:[addr(docs)]},{bccRecipients:[addr(docs)]},{subject:title+' edited'},{internetMessageId:'<other@email.amazonses.com>'},
   {sentDateTime:'2026-12-13T12:56:00Z'}].map(original=>({original})),
  {current:{changeKey:'changed'}},{current:{isDraft:true}},{current:{id:'other'}},
  {files:{'@odata.nextLink':'https://invalid.example'}},{files:{value:[rate]}},{files:{value:[packet,packet]}},
  {files:{value:[packet,{...rate,name:'other.pdf'}]}},{files:{value:[{...packet,isInline:true}]}},
  {files:{value:[{...packet,id:'..'}]}},{bytes:'invalid'},{bytes:'%PDF-'+'x'.repeat(3*1024*1024)},
  {outlook:true,files:{value:[packet,rate]}}]){
  const {result}=await readOriginal(opts);
  assert.equal(result.authPass,true);assert.equal(result.submission,null);
 }
});
test('factor receipts and outgoing invoice copies never enter broker analysis',async()=>{
 const copy={...mail,id:'cc',subject:title,from:addr(docs),isDraft:false};
 const broker={...mail,id:'broker',subject:'Load 1602505',from:addr('ops@broker.example')};
 const loads=[{id:'active',number:'1602505',brokerEmail:factor}];
 assert.deepEqual(identifyBrokerMail([mail,copy,broker],loads).map(row=>row.messageId),['broker']);
 const reader=createBrokerMailbox({token:'synthetic',request:async()=>Response.json({value:[mail,copy]})});
 const review=await reader.requirements('1602505','ops@broker.example');
 assert.deepEqual(review.sources,[]);assert.equal(review.unmatchedSenders,0);
});

test('FirstLine office closure notice requires the full receipt and unchanged footer',()=>{
 const notice='DECEMBER 24TH and 25TH : FirstLine Funding Group will be closing at 12:00 p.m. Thursday, December 24th. Invoice submission CUT OFF TIME is 10:00 a.m. Central Time. FFG will be closed Friday, December 25th for the holiday. We will reopen Monday, December 28th at 8:00 a.m. Central Time. We appreciate your business and cooperation in giving our staff time to spend with family and friends and apologize for any inconvenience. Please contact your Account Manager with any questions.';
 const check=value=>firstlineEvidence({...mail,uniqueBody:{contentType:'text',content:value}},firstlineMetadata(mail));
 const body=fullReceipt.replace('Please consider',notice+' Please consider');
 assert.ok(check(body)?.authPass);
 assert.ok(check(body.replace('25TH :','25TH:'))?.authPass);
 const url='https://na01.safelinks.protection.outlook.com/?'+new URLSearchParams({
  url:'https://www.bankeasy.com/firstlinefunding-group/about-us/mobile-app',data:'05|02|synthetic',sdata:'A'.repeat(43)+'=',reserved:'0'
 });
 const rendered=text=>text.replace('DECEMBER 24TH and 25TH','_DECEMBER 24TH and 25TH_')
  .replace('Thursday, December','_Thursday, December').replace('Central Time.  FFG','Central Time._  FFG')
  .replace('Central Time. FFG','Central Time._ FFG')
  .replace('Mobile\nApp','[_Mobile\nApp_]('+url.replace('funding-group','funding-\ngroup').replace('mobile-app','mobile-\napp')+')')
  .replaceAll('www.firstlinefundinggroup.com','[_www.firstlinefundinggroup.com_](http://www.firstlinefundinggroup.com/)')
  .replace('\nFirstLine Funding Group\n','\n**FirstLine Funding Group**\n');
 assert.ok(check(rendered(body))?.authPass);
 assert.ok(check(rendered(fullReceipt))?.authPass);
 assert.equal(check(rendered(body).replace('bankeasy.com','example.invalid')),null);
 assert.equal(check(rendered(body).replace('Central Time._','Central Time. Invoice rejected._')),null);
 assert.equal(check(body.replace('for the holiday','for the holiday. Invoice rejected')),null);
 assert.equal(check(body+' Payment pending.'),null);
 assert.equal(check(body.replace('have been','have not been')),null);
 assert.equal(check(body.split('Please consider')[0]),null);
});
