// Local mobile regression: office paperwork updates and failed upload recovery.
// visit() rejects every unhandled remote request; no real email or load is changed.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,
  args:process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[]});
const loadId='00000000-0000-4000-8000-000000000003';
const stopKey='1'.repeat(32)+'-1';
const now=()=>new Date().toISOString();
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const documents=['bol','cargo','cargo','seal'].map((kind,i)=>({
  id:'00000000-0000-4000-8000-00000000010'+i,load_id:loadId,
  file_name:kind+'-'+i+(kind==='bol'?'.pdf':'.jpg'),kind:kind==='bol'?'bol':'supporting',attachment_kind:kind,
  mime_type:kind==='bol'?'application/pdf':'image/jpeg',created_at:now(),byte_size:1024,
  sha256:createHash('sha256').update('pickup-'+i).digest('hex'),is_ready:true,chunk_count:1,storage_backend:'database',
}));
const accepted=()=>({status:'accepted',recipient:'assigned@example.test',cc:'driver@example.test',
  loadNumber:'FIX-100',awaitBrokerOk:false,source:'app',sentAt:now(),count:4,parts:2,sentParts:2,
  documentIds:documents.map(d=>d.id)});

async function scenario(trigger){
  let docs=trigger==='profile'?documents.slice(1):[...documents];
  let mail={status:'ready',recipient:'assigned@example.test',cc:'driver@example.test',loadNumber:'FIX-100',
    awaitBrokerOk:false,documentIds:[],sentParts:0};
  const writes=[];
  let fileReads=0,mailReads=0;
  const fixture=await visit(browser,{width:390,height:844},{pickupTools:true,
    configureStops(stops){
      Object.assign(stops[0],{key:stopKey,arrivedAt:now(),doneAt:null,terminalWorkflow:true,
        terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:now(),handledAt:now()},
        bolFiles:docs.filter(d=>d.kind==='bol').map(d=>({id:d.id,name:d.file_name,original:true,attachedAt:d.created_at}))});
    },
    async intercept({req,url,route,stops}){
      const name=url.pathname.split('/').at(-1);
      if(req.method()!=='POST')return false;
      if(name==='rr_lease_download_chunk'){await route.fulfill({json:''});return true;}
      if(name==='rr_pickup_attachments'){fileReads++;await route.fulfill({json:docs});return true;}
      if(name==='rr_pickup_mail_status'){mailReads++;await route.fulfill({json:mail});return true;}
      if(name==='rr_pickup_attachment_file'){
        assert.equal(trigger,'failed');
        writes.push('failed-upload');
        await route.fulfill({status:409,json:{code:'23505',message:'These bytes match different paperwork. Check the original.'}});
        return true;
      }
      if(name==='rr_driver_terminal_step'){
        assert.equal(req.postDataJSON().p_action,'complete');
        assert.equal(mail.status,'accepted');
        writes.push('complete');stops[0].doneAt=now();
        await route.fulfill({json:stops[0]});return true;
      }
      if(name==='rr-pickup-packet'){
        writes.push('email');
        await route.fulfill({status:500,json:{error:'This recovery must not submit another email.'}});return true;
      }
      return false;
    },
  });
  const {page,context,stops}=fixture;
  const pickup=page.locator('li[data-progress] > details').filter({has:page.locator('summary').filter({hasText:stops[0].place})}).first();
  const panel=pickup.locator('[data-pickup-wizard]');
  try{
    await pickup.locator('summary').first().waitFor();
    if(!await pickup.evaluate(el=>el.open))await pickup.locator('summary').first().tap();
    await panel.locator('[data-pickup-saved]').nth(docs.length-1).waitFor();
    assert.equal(await panel.getAttribute('data-pickup-wizard'),'2');
    const readsBefore={files:fileReads,mail:mailReads};
    if(trigger==='failed'){
      await page.getByLabel('Choose pickup BOL file',{exact:true}).setInputFiles({
        name:'duplicate-attempt.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7\nfixture duplicate\n%%EOF'),
      });
      await panel.getByText(/Already filed or linked to other paperwork/).waitFor();
      assert.equal(await button(panel,'Review pickup').isDisabled(),true,'Unacknowledged failed files cannot be silently skipped.');
      assert.equal(await panel.locator('[data-pickup-saved]').count(),4,'Saved originals remain available after a failed attempt.');
      mail=accepted();
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await button(panel,'Continue with saved files').tap();
      await button(panel,'Review pickup').waitFor({state:'visible'});
      await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Review pickup')?.disabled);
      assert.equal(await panel.getByText(/duplicate-attempt.pdf/).count(),0,'Only failed attempts are dismissed.');
    }else if(trigger==='profile'){
      docs=[...documents];mail=accepted();
      await page.locator('summary').filter({hasText:/^Profile$/}).tap();
      await button(page,'Refresh').tap();
      await page.locator('summary').filter({hasText:/^Profile$/}).tap();
    }else{
      await button(panel,'Review pickup').tap();
      await button(panel,'Continue to finish').tap();
      await button(panel,'Finish & send to broker').waitFor();
      mail=accepted();
      if(trigger==='manual')await button(panel,'Refresh files & email').tap();
      else if(trigger==='online')await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      else await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    }
    if(trigger==='failed'){
      await button(panel,'Review pickup').tap();
      await button(panel,'Continue to finish').tap();
    }
    await button(panel,'Finish pickup').waitFor();
    assert.ok(fileReads>readsBefore.files&&mailReads>readsBefore.mail,'Recovery refreshes both saved files and email state.');
    assert.equal(await button(panel,'Finish pickup').isEnabled(),true);
    assert.equal(writes.filter(x=>x==='email').length,0);
    assert.equal(writes.filter(x=>x==='complete').length,0,'Reading an accepted email must not complete movement.');
    await button(panel,'Finish pickup').tap();
    await page.locator('li[data-current] > details > summary').filter({hasText:stops[1].place}).waitFor();
    assert.equal(writes.filter(x=>x==='complete').length,1,'Explicit driver confirmation completes exactly once.');
    assert.equal(writes.filter(x=>x==='email').length,0,'Finish reuses the existing receipt.');
    assert.equal(docs.length,4,'Recovery preserves all saved originals.');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    fixture.check();
    console.log('PASS pickup recovery: '+trigger);
  }catch(error){
    console.error({trigger,fileReads,mailReads,writes},(await panel.innerText()).slice(0,2200));
    throw error;
  }finally{await context.close();}
}

try{
  for(const trigger of process.env.PICKUP_REFRESH_CASE?[process.env.PICKUP_REFRESH_CASE]:['profile','foreground','online','manual','failed'])await scenario(trigger);
}finally{await browser.close();}
