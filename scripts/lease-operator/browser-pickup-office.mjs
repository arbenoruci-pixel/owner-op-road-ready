// Explicit office confirmation on a local mobile fixture; remote calls are denied.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,
  args:process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[]});
const loadId='00000000-0000-4000-8000-000000000003',operatorId='00000000-0000-4000-8000-000000000002';
const carrier='00000000-0000-4000-8000-000000000011',stopKey='1'.repeat(32)+'-1';
const now=()=>new Date().toISOString(),button=(root,name)=>root.getByRole('button',{name,exact:true});
const files=['bol','cargo'].map((kind,i)=>({id:'00000000-0000-4000-8000-00000000010'+i,
  load_id:loadId,file_name:kind+(kind==='bol'?'.pdf':'.jpg'),kind:kind==='bol'?'bol':'supporting',attachment_kind:kind,
  mime_type:kind==='bol'?'application/pdf':'image/jpeg',created_at:now(),byte_size:1024,is_ready:true,
  sha256:createHash('sha256').update(kind).digest('hex'),chunk_count:1,storage_backend:'database'}));

async function journey(mode){
  const writes=[];
  const fixture=await visit(browser,{width:390,height:844},{profile:'carrier',pickupTools:true,
    configureStops(stops){Object.assign(stops[0],{key:stopKey,arrivedAt:now(),doneAt:null,terminalWorkflow:true,
      terminalRules:{sendDocument:true,awaitBrokerOk:mode==='clearance'},
      terminalProgress:{checkedInAt:now(),handledAt:now()},
      bolFiles:[{id:files[0].id,name:files[0].file_name,original:true,attachedAt:now()}]});},
    async intercept({req,url,route,stops}){
      if(req.method()!=='POST')return false;
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_lease_download_chunk'){await route.fulfill({json:''});return true;}
      if(name==='rr_pickup_attachments'){await route.fulfill({json:mode==='missing-bol'?files.slice(1):files});return true;}
      if(name==='rr_pickup_mail_status'){
        await route.fulfill({json:{status:'accepted',source:'app',recipient:'assigned@example.test',cc:'driver@example.test',
          loadNumber:'FIX-100',awaitBrokerOk:mode==='clearance',sentAt:now(),sentParts:2,parts:2,count:2,
          documentIds:(mode==='extra'?files.slice(0,1):files).map(d=>d.id)}});return true;
      }
      if(name==='rr_driver_terminal_step'){
        const actor=JSON.parse(Buffer.from(req.headers().authorization.split('.')[1],'base64url')).sub;
        assert.equal(actor,carrier,'Carrier confirmation uses the carrier session.');
        assert.deepEqual(req.postDataJSON(),{p_load_id:loadId,p_stop_key:stopKey,p_action:'complete'});
        assert.ok(mode==='complete'||mode==='server-error');
        writes.push('complete');
        if(mode==='server-error')await route.fulfill({status:400,json:{code:'22023',message:'Confirm the broker has cleared you to leave.'}});
        else {stops[0].doneAt=now();await route.fulfill({json:stops[0]});}
        return true;
      }
      if(name==='rr-pickup-packet'){
        writes.push('email');await route.fulfill({status:500,json:{error:'Confirmation must reuse the accepted receipt.'}});return true;
      }
      return false;
    },
  });
  const {page,context,stops}=fixture;
  try{
    await page.locator('summary').filter({hasText:/^Profile$/}).tap();
    await page.getByLabel('Workspace').selectOption(operatorId);
    const pickup=page.locator('li[data-progress] > details').filter({has:page.locator('summary').filter({hasText:stops[0].place})}).first();
    await pickup.locator('summary').first().waitFor();
    if(!await pickup.evaluate(el=>el.open))await pickup.locator('summary').first().tap();
    const panel=pickup.locator('[data-pickup-wizard]');
    await button(panel,'Refresh files & email').waitFor();
    await button(panel,'Confirm pickup for driver').waitFor();
    assert.deepEqual(writes,[],'An accepted office email never completes pickup automatically.');
    assert.equal(stops[0].doneAt,null);
    if(['clearance','extra','missing-bol'].includes(mode)){
      assert.equal(await button(panel,'Confirm pickup for driver').isDisabled(),true);
      assert.equal(await button(panel,'Yes, finish pickup').count(),0);
    }else{
      assert.equal(await button(panel,'Confirm pickup for driver').isEnabled(),true);
      await button(panel,'Confirm pickup for driver').tap();
      await panel.getByRole('heading',{name:'Confirm pickup for driver',exact:true}).waitFor();
      assert.deepEqual(writes,[],'Opening the confirmation makes no writes.');
      await button(panel,'Back').tap();
      assert.deepEqual(writes,[],'Cancel keeps pickup open.');
      await button(panel,'Confirm pickup for driver').tap();
      const confirm=button(panel,'Yes, finish pickup');
      await confirm.evaluate(el=>{el.click();el.click();});
      if(mode==='server-error'){
        await panel.getByRole('alert').filter({hasText:'Confirm the broker has cleared you to leave.'}).waitFor();
        assert.equal(stops[0].doneAt,null,'A server rejection cannot show a successful completion.');
        assert.equal(await panel.getByText('✓ Pickup complete',{exact:true}).count(),0);
      }else{
        await page.locator('li[data-current] > details > summary').filter({hasText:stops[1].place}).waitFor();
        assert.ok(stops[0].doneAt);
      }
      assert.deepEqual(writes,['complete'],'Exactly one explicit carrier confirmation and no email.');
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    fixture.check();
    console.log('PASS office pickup: '+mode);
  }catch(error){console.error({mode,writes},(await page.locator('body').innerText()).slice(-2600));throw error;}
  finally{await context.close();}
}
try{for(const mode of ['complete','clearance','extra','missing-bol','server-error'])await journey(mode);}
finally{await browser.close();}
