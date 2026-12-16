import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
import {companyRead,driverReads} from './company-read-fixture.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH || undefined,headless:true});
const viewport={width:390,height:844};
const operatorId='00000000-0000-4000-8000-000000000002';
const load={id:'00000000-0000-4000-8000-000000000003',operator_id:operatorId,load_number:'CONTROL-01',broker_name:'Test broker',steps:[],updated_at:'2026-01-02T09:00:00Z',load_type:'FREIGHT',status:'assigned',broker_rules:{}};
const pdf=await PDFDocument.create();
pdf.addPage().drawText('Signed fixture');
const bytes=Buffer.from(await pdf.save());
const doc={id:'fixture-pod',kind:'pod',file_name:'signed-fixture.pdf',mime_type:'application/pdf',storage_backend:'database',chunk_count:1,is_ready:true,is_current:true,byte_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
try {
  const office=await visit(browser,viewport,{profile:'carrier',intercept:async({req,url,route})=>{
    if(req.method()==='POST'&&url.pathname==='/rest/v1/rpc/rr_company_rate_mail_inbox'){
      assert.deepEqual(req.postDataJSON(),{});
      const entry={id:'00000000-0000-4000-8000-000000000077',name:'Fixture.pdf',subject:'Fixture confirmation',
        sender:'broker@example.test',receivedAt:'2026-01-02T17:00:00Z',size:bytes.length,
        autoState:'review',reason:'driver_unclear',extracted:{broker:'Fixture Broker',loadNumber:'REVIEW-01',fields:{gross_cents:123400}}};
      await route.fulfill({json:{enabled:true,total:1,reviewCount:1,files:[entry],pendingMessages:0}});return true;
    }
    if(req.method()==='POST'&&url.pathname==='/functions/v1/rr-broker-watch'){
      assert.deepEqual(req.postDataJSON(),{action:'rate-pdf',fileId:'00000000-0000-4000-8000-000000000077'});
      await route.fulfill({json:{alreadyFiled:true,loadNumber:'REVIEW-01'}});return true;
    }
    const read=companyRead(req,url,{loadId:load.id});
    if(read){await route.fulfill({json:read});return true;}
    if(req.method()==='GET'&&url.pathname==='/rest/v1/rr_lease_freight_payments'){
      assert.equal(url.searchParams.get('operator_id'),'in.(00000000-0000-4000-8000-000000000012,'+operatorId+')');
      assert.equal(url.searchParams.get('select'),'operator_id,week_start,paid_at,payment_amount_cents');
      assert.equal(url.searchParams.get('limit'),'100');
      await route.fulfill({json:[]});return true;
    }
    return false;
  }});
  const page=office.page;
  const filed=[];
  await page.route('**/rest/v1/**',async route=>{
    const url=new URL(route.request().url()),name=url.pathname.split('/').pop();
    if(name==='rr_lease_loads' && url.searchParams.get('operator_id')==='eq.'+operatorId){
      return route.fulfill({json:url.searchParams.has('id')?load:[load],headers:{'content-range':'0-0/1'}});
    }
    if(name==='rr_lease_documents')return route.fulfill({json:[doc,...filed]});
    if(name==='rr_pickup_attachments' || name==='rr_pickup_attachment_file'){
      const args=route.request().postDataJSON();
      assert.equal(args.p_load_id,load.id);
      assert.equal(args.p_stop_key,office.stops[0].key);
      if(name==='rr_pickup_attachments')return route.fulfill({json:filed});
      assert.equal(args.p_kind,'bol');
      assert.equal(args.p_mime,'application/pdf');
      assert.deepEqual(Buffer.from(args.p_base64,'base64'),bytes);
      const bol={...doc,id:'office-bol',load_id:load.id,kind:'bol',attachment_kind:'bol',file_name:args.p_file_name};
      filed.push(bol);
      return route.fulfill({json:bol});
    }
    if(name==='rr_lease_driver_route') return route.fulfill({json:[office.stops[0],{...office.stops[1],pods:[{id:doc.id,name:doc.file_name}]},{...office.stops[1],key:'delivery-2',number:2,pods:[]}]});
    if(name==='rr_lease_download_chunk')return route.fulfill({json:bytes.toString('base64')});
    if(name==='rr_company_edit_load'){
      const args=route.request().postDataJSON();
      assert.deepEqual(args,{p_operator_id:operatorId,p_load_id:load.id,p_version:load.updated_at,p_changes:{broker_name:'Updated broker'}});
      Object.assign(load,args.p_changes);
      return route.fulfill({json:'2026-01-03T09:00:00Z'});
    }
    return route.fallback();
  });
  await page.locator('summary').filter({hasText:/^Profile$/}).click();
  await page.getByRole('button',{name:'Company control',exact:true}).click();
  const incoming=page.locator('summary').filter({hasText:'Incoming Rate Cons'});
  await incoming.getByText('1 to review',{exact:true}).waitFor();
  await incoming.click();
  const pending=page.getByRole('region',{name:'Pending rate confirmations'});
  await pending.getByText('Choose a driver',{exact:true}).waitFor();
  await pending.getByText('#REVIEW-01 · Fixture Broker · $1234.00',{exact:true}).waitFor();
  await pending.getByRole('button',{name:'Review & auto-fill'}).click();
  await page.getByText('This PDF is already filed on load #REVIEW-01.',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Assign to driver'}).count(),0);
  await incoming.click();
  const team=page.locator('details').filter({has:page.getByText('Team & access',{exact:true})}).last();
  const recipient='trusted-manager@example.test';
  const ownerId='00000000-0000-4000-8000-000000000011';
  let members=[];
  await page.route('**/rest/v1/rpc/rr_company_team',async route=>{
    assert.deepEqual(route.request().postDataJSON(),{p_owner:ownerId});
    return route.fulfill({json:members});
  });
  await page.route('**/api/operator/team/invite',async route=>{
    assert.deepEqual(route.request().postDataJSON(),{ownerId,email:recipient});
    members=[{id:'synthetic-invitation',email:recipient,status:'pending'}];
    return route.fulfill({json:{ok:true}});
  });
  await page.route('**/rest/v1/rpc/rr_company_revoke_admin',async route=>{
    assert.deepEqual(route.request().postDataJSON(),{p_owner:ownerId,p_invite_id:'synthetic-invitation'});
    members=[{...members[0],status:'revoked'}];
    return route.fulfill({json:true});
  });
  await team.locator('summary').click();
  await team.getByLabel('Employee email').fill(recipient);
  await team.getByRole('button',{name:'Send full-access invitation'}).click();
  await team.getByText('Pending acceptance',{exact:true}).waitFor();
  await team.getByRole('button',{name:'Cancel invitation'}).click();
  await team.getByRole('button',{name:'Confirm',exact:true}).click();
  await team.getByText('Access removed',{exact:true}).waitFor();
  await team.locator('summary').click();
  await page.getByRole('button',{name:/Fixture driver/}).click();
  await page.getByRole('button',{name:/CONTROL-01/}).click();
  await page.getByRole('button',{name:/Open POD/}).click();
  await page.getByRole('img',{name:'Page 1 of 1'}).waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
  const panel=page.locator('details[id^="rr-pickup-bol-"]').first();
  await panel.locator('summary').click();
  await panel.getByLabel('Choose pickup BOL file',{exact:true}).setInputFiles({name:'more.pdf',mimeType:'application/pdf',buffer:bytes});
  await panel.getByRole('button',{name:'Save BOL',exact:true}).click();
  await panel.locator('[data-pickup-saved="bol"]').getByText(/more.pdf/).waitFor();
  assert.equal(filed.length,1);
  assert.equal(await panel.evaluate(el=>el.open),true);
  assert.equal(await panel.getByRole('button',{name:/Email BOL to broker/}).count(),0);
  await page.getByRole('button',{name:'Edit load'}).click();
  await page.getByLabel('Broker',{exact:true}).fill('Updated broker');
  await page.getByRole('button',{name:'Save changes'}).click();
  await page.getByText('Updated broker',{exact:true}).waitFor();
  office.check();
  await office.context.close();
  const driver=await visit(browser,viewport,{ratecon:{doc:{...doc,id:"fixture-rate",kind:"ratecon",file_name:"ratecon.pdf",revision:1},encoded:bytes.toString("base64")},intercept:async ({url,route,stops,req})=>{
    if(await driverReads({req,url,route,stops}))return true;
    if(!url.pathname.endsWith('/rpc/rr_lease_driver_route'))return false;
    stops[0].note='Pickup reference 012345. Keep tracking active to avoid a $150 deduction.';
    await route.fulfill({json:stops});return true;
  }});
  await driver.page.getByRole('button',{name:/Driver instructions/}).first().click();
  const dialog=driver.page.getByRole('dialog',{name:/instructions/i});
  await dialog.locator('[data-tone="pickup"] strong').filter({hasText:'012345'}).waitFor();
  await dialog.locator('[data-tone="penalty"] strong').filter({hasText:'$150'}).waitFor();
  await dialog.getByRole('button',{name:'Larger text'}).click();
  await dialog.getByRole('button',{name:'Read all'}).waitFor();
  await dialog.getByRole('button',{name:'Original rate confirmation'}).click();
  await driver.page.getByRole('dialog',{name:'Rate confirmation',exact:true}).getByRole('img',{name:'Page 1 of 1'}).waitFor();
  driver.check();
  console.log('Passed company directory, POD PDF, load edit and colored driver instructions.');
} finally { await browser.close(); }
