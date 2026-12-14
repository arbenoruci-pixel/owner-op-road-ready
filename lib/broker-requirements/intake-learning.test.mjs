import test from 'node:test';
import assert from 'node:assert/strict';
import {firstlineSubject,firstlineMetadata,firstlineEvidence,runIntakeLearning} from '../../supabase/functions/_shared/intake-learning.js';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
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
