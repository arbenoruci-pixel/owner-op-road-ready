// Local-only mobile invitation regression. All identities, memberships, API
// responses and clipboard writes are synthetic; no external invitation is sent.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const playwright=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {chromium}=playwright.chromium?playwright:playwright.default;
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname),'Use a local RoadReady server.');
const args=process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[];
assert.ok(Array.isArray(args)&&args.every(arg=>typeof arg==='string'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(11),pendingId=id(81),createdId=id(85);
const pendingEmail='pending@example.test',newEmail='new.office@example.test';
const members=[
  {id:pendingId,email:pendingEmail,status:'pending'},
  {id:id(82),email:'accepted@example.test',status:'active'},
  {id:id(83),email:'revoked@example.test',status:'revoked'},
  {id:id(84),email:'expired@example.test',status:'expired'},
];
const operators=[
  {id:id(12),workspace_kind:'carrier',carrier_user_id:owner,driver_user_id:null,company_name:'Fixture office',driver_name:'Fixture owner'},
  {id:id(2),workspace_kind:'leased',carrier_user_id:owner,driver_user_id:id(1),company_name:'Fixture carrier',driver_name:'Fixture driver'},
];
const links=[],mail=[],unexpectedWrites=[];
let failMail=false,teamReads=0;

function assertPublicInvitation(value,expectedId){
  const url=new URL(value);
  assert.equal(url.origin,'https://owner-op-road-ready.vercel.app');
  assert.equal(url.pathname,'/operator');
  assert.deepEqual([...url.searchParams.keys()],['company','invite']);
  assert.equal(url.searchParams.get('company'),'1');
  assert.equal(url.searchParams.get('invite'),expectedId);
  assert.equal(url.hash,'');
  assert.equal(url.username,'');
  assert.equal(url.password,'');
  assert.doesNotMatch(value,/token|secret|password|access_token|refresh_token|code=/i);
}

const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args});
let fixture;
try{
  fixture=await visit(browser,{width:375,height:812},{profile:'carrier',emptyLoads:true,
    intercept:async({req,url,route})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').pop();
      const reply=async(json,status=200)=>{await route.fulfill({json,status});return true;};
      if(name==='rr_company_office_operators')return reply(operators);
      if(name==='rr_company_pending_admin_invites')return reply([]);
      if(name==='rr_company_team'){
        assert.equal(req.method(),'POST');
        assert.deepEqual(req.postDataJSON(),{p_owner:owner});
        teamReads++;
        return reply(members);
      }
      if(url.origin===origin&&['/api/operator/team/link','/api/operator/team/invite'].includes(url.pathname)){
        assert.equal(req.method(),'POST');
        const token=req.headers().authorization?.split(' ')[1];
        assert.ok(token,'An authenticated session accompanies every invitation API request.');
        assert.equal(JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub,owner);
        const body=req.postDataJSON();
        assert.equal(body.ownerId,owner);
        assert.deepEqual(Object.keys(body).sort(),['email','ownerId']);
        if(url.pathname.endsWith('/link')){
          links.push(body);
          assert.equal(body.email,newEmail);
          if(!members.some(member=>member.id===createdId))members.unshift({id:createdId,email:newEmail,status:'pending'});
          return reply({id:createdId,email:newEmail,url:'https://owner-op-road-ready.vercel.app/operator?company=1&invite='+createdId});
        }
        mail.push(body);
        assert.equal(body.email,pendingEmail);
        return failMail
          ?reply({error:'Email delivery could not be confirmed. Refresh the team list before resending.'},503)
          :reply({ok:true});
      }
      if(url.origin===origin&&url.pathname.startsWith('/api/')&&req.method()!=='GET'){
        unexpectedWrites.push(req.method()+' '+url.pathname);
        await route.abort();return true;
      }
      return false;
    },
  });
  const {page}=fixture;
  page.setDefaultTimeout(18000);
  await page.getByLabel('Profile',{exact:true}).tap();
  await page.getByRole('button',{name:'Company control',exact:true}).tap();
  const teamSummary=page.locator('summary').filter({hasText:'Team & access'});
  const team=teamSummary.locator('..');
  await teamSummary.tap();
  await team.getByLabel('Employee email',{exact:true}).waitFor();
  const row=email=>team.locator('div > strong').filter({hasText:email}).locator('..');
  await row(pendingEmail).getByText('Pending acceptance',{exact:true}).waitFor();

  // Active and revoked memberships never expose a pending invitation action.
  await row('accepted@example.test').getByText('Accepted · Full access',{exact:true}).waitFor();
  await row('revoked@example.test').getByText('Access removed',{exact:true}).waitFor();
  for(const email of ['accepted@example.test','revoked@example.test']){
    assert.equal(await row(email).getByRole('button',{name:/copy.*link|renew.*link|resend/i}).count(),0);
  }

  // A stored pending membership already supplies the public reference. Copying
  // it does not create another invitation or submit an email.
  await row(pendingEmail).getByRole('button',{name:'Copy Invitation Link',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Invitation link copied.'}).waitFor();
  assertPublicInvitation(await page.evaluate(()=>window.fixtureClipboard),pendingId);
  assert.deepEqual([links.length,mail.length],[0,0]);
  const pendingLink=team.getByRole('textbox',{name:'Invitation link for '+pendingEmail,exact:true});
  assert.equal(await pendingLink.getAttribute('readonly'),'');

  // Clipboard permission failure leaves a full selectable URL on the phone.
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new DOMException('Denied','NotAllowedError');};});
  await row(pendingEmail).getByRole('button',{name:'Copy Invitation Link',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Invitation link ready. Select and copy the link below.'}).waitFor();
  assertPublicInvitation(await pendingLink.inputValue(),pendingId);
  await pendingLink.tap();
  const selection=await pendingLink.evaluate(input=>({start:input.selectionStart,end:input.selectionEnd,length:input.value.length}));
  assert.deepEqual(selection,{start:0,end:selection.length,length:selection.length});
  assert.deepEqual([links.length,mail.length],[0,0]);
  await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.fixtureClipboard=text;};});
  await team.getByRole('button',{name:'Copy link again',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Invitation link copied.'}).waitFor();

  // The create path uses only the invitation-link API and preserves the
  // recipient verification requirement in its share instructions.
  await team.getByLabel('Employee email',{exact:true}).fill('NEW.Office@example.test');
  await team.getByRole('button',{name:'Create invitation link',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Share it with '+newEmail+'.'}).waitFor();
  assertPublicInvitation(await page.evaluate(()=>window.fixtureClipboard),createdId);
  assert.deepEqual(links,[{ownerId:owner,email:newEmail}]);
  assert.equal(mail.length,0);
  assert.equal(await team.getByLabel('Employee email',{exact:true}).inputValue(),'');
  await team.getByText(/First-time access requires email verification/).waitFor();
  await row(newEmail).getByRole('button',{name:'Copy Invitation Link',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Share it with '+newEmail+'.'}).waitFor();
  assert.equal(links.length,1);
  assert.equal(mail.length,0);

  // Successful transport submission is never represented as delivery or as
  // acceptance of company access.
  await row(pendingEmail).getByRole('button',{name:'Resend invitation by email',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Invitation email submitted for '+pendingEmail+'. Delivery is not confirmed.'}).waitFor();
  await row(pendingEmail).getByText('Email submitted · Delivery not confirmed',{exact:true}).waitFor();
  await row(pendingEmail).getByText('Pending acceptance',{exact:true}).waitFor();
  assert.equal(mail.length,1);
  assert.equal(await row(pendingEmail).getByText(/Email delivered|Invitation sent|Accepted · Full access/i).count(),0);

  // A transport failure remains explicit while the stored invitation can
  // still be copied safely without another send attempt.
  failMail=true;
  await row(pendingEmail).getByRole('button',{name:'Resend invitation by email',exact:true}).tap();
  await team.getByRole('alert').filter({hasText:'Email delivery could not be confirmed.'}).waitFor();
  await row(pendingEmail).getByText('Email delivery not confirmed',{exact:true}).waitFor();
  await row(pendingEmail).getByRole('button',{name:'Copy Invitation Link',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Share it with '+pendingEmail+'.'}).waitFor();
  assertPublicInvitation(await page.evaluate(()=>window.fixtureClipboard),pendingId);
  assert.deepEqual([links.length,mail.length],[1,2]);

  const dimensions=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(dimensions.scroll<=dimensions.width+1,'Invitation controls fit a phone screen.');
  if(process.env.COMPANY_SCREENSHOTS){
    await mkdir(process.env.COMPANY_SCREENSHOTS,{recursive:true});
    await team.screenshot({path:join(process.env.COMPANY_SCREENSHOTS,'invitation-links-phone.png')});
  }
  assert.ok(teamReads>0);
  assert.deepEqual(unexpectedWrites,[]);
  assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
  fixture.check();
  console.log('Passed mobile invitation creation, no-email copying, manual clipboard fallback, verified-email guidance, truthful email status and membership action limits.');
}catch(error){
  if(fixture)console.error(await fixture.page.locator('body').innerText(),{links,mail,unexpectedWrites});
  throw error;
}finally{
  await fixture?.context.close();
  await browser.close();
}
