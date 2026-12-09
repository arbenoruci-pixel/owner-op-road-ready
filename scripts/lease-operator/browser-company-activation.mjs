// Local-only mobile regression. Every identity, code, password and response is
// synthetic. No real account activation, invitation or email is submitted.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const imported=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {chromium}=imported.chromium?imported:imported.default;
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname),'Use a local RoadReady server.');
const args=process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[];
assert.ok(Array.isArray(args)&&args.every(arg=>typeof arg==='string'));
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args});
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(11),invitationId=id(81),recipientId=id(91),email='new.office@example.test';
const code='ABCD-EFGH-JKMP',normalized=code.replaceAll('-','');
const password='Fixture long passphrase 473!';
const activationUrl='https://owner-op-road-ready.vercel.app/operator?company=1&invite='+invitationId+'&activate=1';
const screenshotDir=process.env.COMPANY_SCREENSHOTS;

async function assertFits(page){
  const size=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(size.scroll<=size.width+1,'Activation controls fit a phone screen.');
}

async function ownerView(manager=false){
  const scope=manager?id(98):owner;
  const members=[{id:invitationId,email,status:'pending'},{id:id(82),email:'active@example.test',status:'active'}];
  const requests=[],unexpected=[];
  const fixture=await visit(browser,{width:375,height:812},{profile:'carrier',emptyLoads:true,
    intercept:async({req,url,route})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').pop();
      const reply=async(json,status=200)=>{await route.fulfill({json,status});return true;};
      if(name==='rr_company_my_offices')return reply([{owner_id:scope,role:manager?'admin':'owner'}]);
      if(name==='rr_company_office_operators')return reply([{id:id(12),workspace_kind:'carrier',carrier_user_id:scope,driver_user_id:null,company_name:'Fixture company',driver_name:'Fixture owner'}]);
      if(name==='rr_company_pending_admin_invites')return reply([]);
      if(name==='rr_company_team'){
        assert.deepEqual(req.postDataJSON(),{p_owner:scope});
        return reply(members);
      }
      if(url.origin===origin&&url.pathname==='/api/operator/team/code'){
        assert.ok(!manager,'A delegated manager has no activation-code action.');
        assert.equal(req.method(),'POST');
        const body=req.postDataJSON();requests.push(body);
        assert.equal(JSON.parse(Buffer.from(req.headers().authorization.split(' ')[1].split('.')[1],'base64url')).sub,owner);
        assert.deepEqual(Object.keys(body).sort(),['email','ownerId']);
        assert.equal(body.ownerId,owner);
        if(body.email==='existing@example.test')return reply({error:'This account already exists. Ask them to sign in with their own password.'},409);
        assert.equal(body.email,email);
        return reply({id:invitationId,email,code,activationUrl,expiresAt:new Date(Date.now()+15*60_000).toISOString()});
      }
      if(url.origin===origin&&url.pathname.startsWith('/api/')&&req.method()!=='GET'){
        unexpected.push(req.method()+' '+url.pathname);await route.abort();return true;
      }
      return false;
    },
  });
  const {page}=fixture;
  if(manager){
    await page.goto(origin+'/operator?company=1');
  }else{
    await page.getByLabel('Profile',{exact:true}).tap();
    await page.getByRole('button',{name:'Company control',exact:true}).tap();
  }
  const summary=page.locator('summary').filter({hasText:'Team & access'}),team=summary.locator('..');
  await summary.tap();
  await team.getByLabel('Employee email',{exact:true}).waitFor();
  return {...fixture,team,requests,unexpected};
}

let office,delegate,recipient,recovery;
try{
  office=await ownerView();
  const {page,team,requests}=office;
  const form=team.locator('form');
  await team.getByLabel('Employee email',{exact:true}).fill('NEW.Office@example.test');
  // Enter defaults to creating the owner's code; no email or link API is sent.
  await team.getByLabel('Employee email',{exact:true}).press('Enter');
  const card=team.getByRole('region',{name:'Share activation code'});
  await card.getByLabel('Activation code',{exact:true}).waitFor();
  assert.deepEqual(requests,[{ownerId:owner,email}]);
  assert.equal(await card.getByLabel('Activation code',{exact:true}).inputValue(),code);
  assert.equal(await card.getByLabel('Activation link',{exact:true}).inputValue(),activationUrl);
  assert.equal(new URL(activationUrl).searchParams.has('code'),false);
  assert.equal(await team.getByLabel('Employee email',{exact:true}).inputValue(),'');
  await card.getByRole('button',{name:'Copy code',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Activation details copied.'}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureClipboard),code);
  await card.getByRole('button',{name:'Copy code & link',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Activation details copied.'}).waitFor();
  const copied=await page.evaluate(()=>window.fixtureClipboard);
  assert.ok(copied.includes(email)&&copied.includes(code)&&copied.includes(activationUrl));
  assert.doesNotMatch(copied,/access_token|refresh_token|token_hash/);
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new DOMException('Denied','NotAllowedError');};});
  await card.getByRole('button',{name:'Copy code',exact:true}).tap();
  await team.getByRole('status').filter({hasText:'Select and copy the activation code and link below.'}).waitFor();
  const codeInput=card.getByLabel('Activation code',{exact:true});
  await codeInput.tap();
  assert.equal(await codeInput.evaluate(node=>node.selectionEnd-node.selectionStart),code.length);
  assert.equal(await page.evaluate(code=>Object.values(localStorage).some(value=>value.includes(code))||Object.values(sessionStorage).some(value=>value.includes(code)),code),false);
  await assertFits(page);
  if(screenshotDir){await mkdir(screenshotDir,{recursive:true});await team.screenshot({path:join(screenshotDir,'owner-activation-code-phone.png')});}
  const activeRow=team.locator('div > strong').filter({hasText:'active@example.test'}).locator('..');
  assert.equal(await activeRow.getByRole('button',{name:'Create activation code',exact:true}).count(),0);
  // Switching recipients removes the prior secret and shows an existing-account
  // rejection instead of presenting another person's login code.
  await team.getByLabel('Employee email',{exact:true}).fill('existing@example.test');
  assert.equal(await card.count(),0);
  await form.getByRole('button',{name:'Create activation code',exact:true}).tap();
  await team.getByRole('alert').filter({hasText:'This account already exists.'}).waitFor();
  assert.equal(await card.count(),0);
  assert.deepEqual(office.unexpected,[]);office.check();

  delegate=await ownerView(true);
  assert.equal(await delegate.team.getByRole('button',{name:'Create activation code',exact:true}).count(),0);
  assert.equal(await delegate.team.getByRole('button',{name:'Create invitation link',exact:true}).count(),1);
  assert.deepEqual(delegate.requests,[]);assert.deepEqual(delegate.unexpected,[]);delegate.check();

  recipient=await browser.newContext({viewport:{width:375,height:812},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const publicPage=await recipient.newPage();
  const calls=[],blocked=[],errors=[];
  const user={id:recipientId,email,role:'authenticated',aud:'authenticated',email_confirmed_at:new Date().toISOString(),app_metadata:{provider:'email'},user_metadata:{}};
  const expires=Math.floor(Date.now()/1000)+3600;
  const segment=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const access=segment({alg:'HS256',typ:'JWT'})+'.'+segment({sub:recipientId,role:'authenticated',exp:expires})+'.c3ludGhldGlj';
  publicPage.on('pageerror',error=>errors.push(error.message));
  await recipient.routeWebSocket('**/*',ws=>{if(new URL(ws.url()).origin===origin)ws.connectToServer();else ws.close();});
  await recipient.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop();
    if(url.origin===origin&&req.method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue();
    if(url.origin===origin&&url.pathname==='/api/operator/team/activate'){
      assert.equal(req.method(),'POST');assert.equal(req.headers().authorization,undefined);
      const body=req.postDataJSON();calls.push(body);
      assert.deepEqual(Object.keys(body).sort(),['code','email','inviteId','password']);
      assert.equal(body.inviteId,invitationId);assert.equal(body.email,email);assert.equal(body.password,password);
      if(calls.length===1)return route.fulfill({status:403,json:{error:'This code is invalid or expired. Ask the company owner for a new code.'}});
      assert.equal(body.code,normalized);
      return route.fulfill({json:{session:{access_token:access,refresh_token:'synthetic-recipient-refresh'},needsPasswordSetup:false}});
    }
    if(url.hostname.endsWith('.supabase.co')){
      if(req.method()==='OPTIONS')return route.fulfill({status:204});
      if(url.pathname==='/auth/v1/user'&&req.method()==='GET')return route.fulfill({json:user});
      if(name==='rr_company_my_offices')return route.fulfill({json:[{owner_id:owner,role:'admin'}]});
      if(name==='rr_company_office_operators'||name==='rr_company_pending_admin_invites')return route.fulfill({json:[]});
      if(url.pathname.startsWith('/rest/v1/')&&req.method()==='GET')return route.fulfill({json:[]});
      if(name==='rr_company_needs_attention'||name==='rr_company_control_loads')return route.fulfill({json:[]});
    }
    blocked.push(req.method()+' '+url.pathname);return route.abort();
  });
  await publicPage.goto(origin+'/operator?company=1&invite='+invitationId+'&activate=1');
  const activation=publicPage.getByRole('region',{name:'Activate company invitation'});
  await activation.getByLabel('Invited email',{exact:true}).fill('NEW.Office@example.test');
  await activation.getByLabel('Activation code',{exact:true}).fill('abcd efgh jkmp');
  await activation.getByLabel('New password',{exact:true}).fill(password);
  await activation.getByLabel('Confirm new password',{exact:true}).fill(password+'x');
  await activation.getByRole('button',{name:'Activate and join company',exact:true}).tap();
  await activation.getByRole('alert').filter({hasText:'The passwords do not match.'}).waitFor();
  assert.equal(calls.length,0);
  await activation.getByLabel('New password',{exact:true}).fill('🧪'.repeat(6));
  await activation.getByLabel('Confirm new password',{exact:true}).fill('🧪'.repeat(6));
  await activation.getByRole('button',{name:'Activate and join company',exact:true}).tap();
  await activation.getByRole('alert').filter({hasText:'Choose a password with at least 12 characters.'}).waitFor();
  assert.equal(calls.length,0,'The minimum counts Unicode code points.');
  await activation.getByLabel('New password',{exact:true}).fill('🧪'.repeat(30));
  await activation.getByLabel('Confirm new password',{exact:true}).fill('🧪'.repeat(30));
  await activation.getByRole('button',{name:'Activate and join company',exact:true}).tap();
  await activation.getByRole('alert').filter({hasText:'This password is too long.'}).waitFor();
  assert.equal(calls.length,0,'The password byte limit is checked before sending credentials.');
  await activation.getByLabel('New password',{exact:true}).fill(password);
  await activation.getByLabel('Confirm new password',{exact:true}).fill(password);
  await activation.getByRole('button',{name:'Activate and join company',exact:true}).tap();
  await activation.getByRole('alert').filter({hasText:'This code is invalid or expired.'}).waitFor();
  assert.equal(calls.length,1);
  assert.equal(await publicPage.evaluate(()=>localStorage.getItem('road-ready-leased-operator-v1')),null);
  assert.equal(await publicPage.evaluate(({code,password})=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(value=>value.includes(code)||value.includes(password)),{code:normalized,password}),false);
  await assertFits(publicPage);
  if(screenshotDir)await activation.screenshot({path:join(screenshotDir,'recipient-activation-phone.png')});
  await activation.getByRole('button',{name:'Activate and join company',exact:true}).tap();
  await publicPage.waitForURL(origin+'/operator?company=1');
  assert.equal(calls.length,2);
  const stored=await publicPage.evaluate(()=>JSON.parse(localStorage.getItem('road-ready-leased-operator-v1')));
  assert.equal(stored.user.id,recipientId);
  assert.equal(stored.user.email,email);
  assert.ok(!JSON.stringify(stored).includes(password)&&!JSON.stringify(stored).includes(normalized));
  assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);

  // A valid one-time activation may require another password choice. The
  // recipient's session is retained; neither session nor password recovery
  // submits the already-consumed code again.
  recovery=await browser.newContext({viewport:{width:375,height:812},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const retryPage=await recovery.newPage();
  const recoveryBlocked=[],recoveryErrors=[],passwordUpdates=[];
  let activationCalls=0,failSessionRead=true,switchedSession=false;
  const otherUser={...user,id:id(92),email:'another@example.test'};
  const otherAccess=segment({alg:'HS256',typ:'JWT'})+'.'+segment({sub:otherUser.id,role:'authenticated',exp:expires})+'.c3ludGhldGlj';
  retryPage.on('pageerror',error=>recoveryErrors.push(error.message));
  await recovery.routeWebSocket('**/*',ws=>{if(new URL(ws.url()).origin===origin)ws.connectToServer();else ws.close();});
  await recovery.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop();
    if(url.origin===origin&&req.method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue();
    if(url.origin===origin&&url.pathname==='/api/operator/team/activate'){
      activationCalls++;
      assert.equal(activationCalls,1,'A consumed activation code is never submitted again.');
      assert.deepEqual(req.postDataJSON(),{inviteId:invitationId,email,code:normalized,password});
      return route.fulfill({json:{session:{access_token:access,refresh_token:'synthetic-password-recovery'},needsPasswordSetup:true}});
    }
    if(url.hostname.endsWith('.supabase.co')){
      if(req.method()==='OPTIONS')return route.fulfill({status:204});
      if(url.pathname==='/auth/v1/user'){
        assert.equal(req.headers().authorization,'Bearer '+access);
        if(req.method()==='GET'){
          if(failSessionRead)return route.fulfill({status:401,json:{msg:'Fixture sign-in unavailable',code:'bad_jwt'}});
          if(passwordUpdates.length===1&&!switchedSession){
            // Simulate another tab changing the current account while the
            // original recipient's explicit-token verification is in flight.
            switchedSession=true;
            await req.frame().evaluate(session=>localStorage.setItem('road-ready-leased-operator-v1',JSON.stringify(session)),{
              access_token:otherAccess,refresh_token:'synthetic-other-refresh',expires_at:expires,expires_in:3600,token_type:'bearer',user:otherUser,
            });
          }
          return route.fulfill({json:user});
        }
        if(req.method()==='PUT'){
          const body=req.postDataJSON();
          assert.deepEqual(Object.keys(body),['password']);
          passwordUpdates.push(body.password);
          return passwordUpdates.length===1
            ?route.fulfill({status:422,json:{msg:'Choose a stronger password.',code:'weak_password'}})
            :route.fulfill({json:{...user,updated_at:new Date().toISOString()}});
        }
      }
      if(name==='rr_company_my_offices')return route.fulfill({json:[{owner_id:owner,role:'admin'}]});
      if(name==='rr_company_office_operators'||name==='rr_company_pending_admin_invites')return route.fulfill({json:[]});
      if(url.pathname.startsWith('/rest/v1/')&&req.method()==='GET')return route.fulfill({json:[]});
      if(name==='rr_company_needs_attention'||name==='rr_company_control_loads')return route.fulfill({json:[]});
    }
    recoveryBlocked.push(req.method()+' '+url.pathname);return route.abort();
  });
  await retryPage.goto(origin+'/operator?company=1&invite='+invitationId+'&activate=1');
  const retryForm=retryPage.getByRole('region',{name:'Activate company invitation'});
  await retryForm.getByLabel('Invited email',{exact:true}).fill(email);
  await retryForm.getByLabel('Activation code',{exact:true}).fill(code);
  await retryForm.getByLabel('New password',{exact:true}).fill(password);
  await retryForm.getByLabel('Confirm new password',{exact:true}).fill(password);
  await retryForm.getByRole('button',{name:'Activate and join company',exact:true}).tap();
  await retryForm.getByRole('button',{name:'Try opening account again',exact:true}).waitFor();
  assert.equal(await retryForm.getByRole('button',{name:'Use my password',exact:true}).count(),1);
  assert.equal(await retryForm.getByLabel('Activation code',{exact:true}).count(),0);
  assert.equal(activationCalls,1);
  failSessionRead=false;
  await retryForm.getByRole('button',{name:'Try opening account again',exact:true}).tap();
  await retryForm.getByRole('heading',{name:'Set your password',exact:true}).waitFor();
  assert.equal(await retryForm.getByLabel('Activation code',{exact:true}).count(),0);
  assert.equal(await retryForm.getByLabel('New password',{exact:true}).inputValue(),'');
  assert.equal(await retryForm.getByLabel('Invited email',{exact:true}).getAttribute('readonly'),'');
  assert.equal(await retryPage.evaluate(()=>JSON.parse(localStorage.getItem('road-ready-leased-operator-v1')).user.id),recipientId);
  const rejectedPassword='Fixture rejected passphrase 594!';
  const acceptedPassword='Fixture recipient passphrase 964!';
  await retryForm.getByLabel('New password',{exact:true}).fill(rejectedPassword);
  await retryForm.getByLabel('Confirm new password',{exact:true}).fill(rejectedPassword);
  await retryForm.getByRole('button',{name:'Save password and open company',exact:true}).tap();
  await retryForm.getByRole('alert').filter({hasText:'Choose a stronger password.'}).waitFor();
  assert.deepEqual(passwordUpdates,[rejectedPassword]);assert.equal(activationCalls,1);
  assert.ok(new URL(retryPage.url()).searchParams.has('activate'),'Password rejection keeps the setup screen open.');
  await assertFits(retryPage);
  if(screenshotDir)await retryForm.screenshot({path:join(screenshotDir,'activation-password-retry-phone.png')});
  await retryForm.getByLabel('New password',{exact:true}).fill(acceptedPassword);
  await retryForm.getByLabel('Confirm new password',{exact:true}).fill(acceptedPassword);
  await retryForm.getByRole('button',{name:'Save password and open company',exact:true}).tap();
  await retryForm.getByRole('alert').filter({hasText:'Your password was saved. Open your account again to continue.'}).waitFor();
  assert.deepEqual(passwordUpdates,[rejectedPassword,acceptedPassword]);assert.equal(activationCalls,1);
  assert.ok(switchedSession,'The regression exercised an account switch during token verification.');
  assert.equal(await retryPage.evaluate(()=>JSON.parse(localStorage.getItem('road-ready-leased-operator-v1')).user.id),otherUser.id);
  await retryForm.getByRole('button',{name:'Try opening account again',exact:true}).tap();
  await retryPage.waitForURL(origin+'/operator?company=1');
  assert.equal(activationCalls,1);assert.equal(passwordUpdates.length,2);
  const recoveryStored=await retryPage.evaluate(()=>localStorage.getItem('road-ready-leased-operator-v1'));
  assert.equal(JSON.parse(recoveryStored).user.id,recipientId);
  for(const secret of [normalized,password,rejectedPassword,acceptedPassword])assert.ok(!recoveryStored.includes(secret));
  assert.deepEqual(recoveryBlocked,[]);assert.deepEqual(recoveryErrors,[]);
  console.log('PASS — owner-only manual code creation, no email send, clipboard fallback, recipient isolation, phone layout, Unicode password validation, session recovery and token-bound password retry without code reuse.');
}finally{
  await office?.context.close();await delegate?.context.close();await recipient?.close();await recovery?.close();await browser.close();
}
