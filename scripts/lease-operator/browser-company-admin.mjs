// Run only against the local operator app. Every identity, invitation and RPC response is synthetic.
import assert from 'node:assert/strict';
import {visit} from './browser-arrival-email.mjs';
import {driverReads} from './company-read-fixture.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const owner='00000000-0000-4000-8000-000000000081', invite='00000000-0000-4000-8000-000000000082';
const operator={id:'00000000-0000-4000-8000-000000000083',workspace_kind:'carrier',driver_name:'Owner driver',company_name:'Example freight',carrier_user_id:owner};
const foreign={...operator,id:'00000000-0000-4000-8000-000000000084',driver_name:'Foreign driver',carrier_user_id:'00000000-0000-4000-8000-000000000085'};
let state='wrong-account',accepted=0;
try{
  const fixture=await visit(browser,{width:390,height:844},{intercept:driverReads});
  const {page}=fixture;
  await page.route('**/rest/v1/rr_lease_settlements?*',async route=>{
    const request=route.request(),query=new URL(request.url()).searchParams;
    assert.equal(state,'active');
    assert.equal(request.method(),'GET');
    assert.equal(query.get('operator_id'),'in.('+operator.id+')');
    assert.equal(query.get('select'),'id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents');
    assert.equal(query.get('status'),null);
    assert.equal(query.get('limit'),'100');
    return route.fulfill({json:[]});
  });
  await page.route('**/rest/v1/rr_lease_freight_payments?*',async route=>{
    const request=route.request(),query=new URL(request.url()).searchParams;
    assert.equal(state,'active');
    assert.equal(request.method(),'GET');
    assert.equal(query.get('operator_id'),'in.('+operator.id+')');
    assert.equal(query.get('select'),'operator_id,week_start,paid_at,payment_amount_cents');
    assert.equal(query.get('limit'),'100');
    return route.fulfill({json:[]});
  });
  await page.route('**/rest/v1/rpc/**',async route=>{
    const name=new URL(route.request().url()).pathname.split('/').pop();
    if(name==='rr_company_my_offices')return route.fulfill({json:state==='active'?[{owner_id:owner,role:'admin'}]:[]});
    if(name==='rr_company_office_operators')return route.fulfill({json:state==='active'?[operator,foreign]:[]});
    if(name==='rr_company_pending_admin_invites')return route.fulfill({json:state==='pending'?[{id:invite,company_name:operator.company_name}]:[]});
    if(name==='rr_company_accept_admin'){
      assert.equal(state,'pending');
      assert.deepEqual(route.request().postDataJSON(),{p_invite_id:invite});
      accepted++;state='active';return route.fulfill({json:owner});
    }
    if(name==='rr_lease_open_driver_workspace')return route.fulfill({json:[]});
    return route.fallback();
  });
  const link=origin+'/operator?company=1&invite='+invite;
  await page.goto(link);
  await page.getByText(/unavailable for the signed-in email/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Accept invitation'}).count(),0);
  state='pending';await page.getByRole('button',{name:'Check access again'}).click();
  await page.getByText('Example freight',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:/Office tools/}).count(),0);
  await page.getByRole('button',{name:'Accept invitation'}).click();
  await page.getByRole('heading',{name:'Company control · private'}).waitFor();
  await page.getByRole('button',{name:/Owner driver/}).waitFor();
  assert.equal(await page.getByText('Foreign driver',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Other carrier tools'}).count(),0);
  assert.equal(await page.getByRole('navigation',{name:'Operator tabs'}).count(),0);
  await page.getByRole('button',{name:'Payment history'}).waitFor();
  await page.getByText('Team & access',{exact:true}).waitFor();
  assert.equal(accepted,1);
  assert.ok(!new URL(page.url()).searchParams.has('invite'));
  await page.goto(origin+'/operator');
  await page.getByRole('heading',{name:'Company control · private'}).waitFor();
  await page.getByRole('button',{name:/Owner driver/}).waitFor();
  state='revoked';
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.getByText(/No company access is assigned/).waitFor();
  assert.equal(await page.getByRole('button',{name:/Owner driver/}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Payment history'}).count(),0);
  fixture.check();
  console.log('Passed manager invitation, verified-email mismatch, scoped office, admin-only PWA entry and revoked access.');
}finally{await browser.close();}
