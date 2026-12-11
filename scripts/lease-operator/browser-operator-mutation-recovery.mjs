// Local synthetic requests only: stall responses after submission and verify
// that the driver can leave safely without duplicating a write or original.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const button=(root,name)=>root.getByRole('button',{name,exact:true});
async function observed(predicate){for(let i=0;i<80&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,50));assert.ok(predicate());}

async function stalledBol(){
  const calls=[];let saved;
  const fixture=await visit(browser,{width:390,height:844},{pickupTools:true,
    configureStops(stops){Object.assign(stops[0],{arrivedAt:new Date().toISOString(),terminalWorkflow:true,
      terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:new Date().toISOString(),handledAt:new Date().toISOString()},bolFiles:[]});},
    async intercept({req,url,route}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_pickup_mail_status'){await route.fulfill({json:{status:'ready',documentIds:[],recipient:'assigned@example.test',cc:'driver@example.test',parts:1,sentParts:0}});return true;}
      if(name==='rr_driver_stop_mail_receipts'){await route.fulfill({json:[]});return true;}
      if(name==='rr_driver_terminal_step'||name==='rr-pickup-packet')throw Error('Recovery cannot finish a stop or send email.');
      if(name==='rr_pickup_attachment_file'){
        const body=req.postDataJSON();calls.push(body);
        if(calls.length===1){
          saved={id:'00000000-0000-4000-8000-000000000005',load_id:body.p_load_id,kind:'bol',attachment_kind:'bol',file_name:body.p_file_name,
            storage_backend:'database',chunk_count:1,mime_type:body.p_mime,byte_size:Buffer.from(body.p_base64,'base64').length,sha256:body.p_sha256,is_ready:true};
          return true; // The server has the original; its confirmation never arrives.
        }
        assert.deepEqual(body,calls[0],'manual retry uses the same PDF, hash, stop and request ID');
        await route.fulfill({json:saved});return true;
      }
      if(name==='rr_pickup_attachments'&&calls.length>1){await route.fulfill({json:[saved]});return true;}
      return false;
    },
  });
  const {page,context}=fixture;
  try{
    await page.evaluate(()=>Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{throw new DOMException('Synthetic import','NotAllowedError');}}}));
    const encoded=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=1400;
      const g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,1000,1400);g.fillStyle='#14283d';g.font='bold 36px sans-serif';g.fillText('SYNTHETIC RECOVERY BOL',70,100);
      g.font='24px sans-serif';for(let i=0;i<20;i++)g.fillText('Fixture shipping item '+(i+1)+' · Quantity 123',70,190+i*45);
      g.fillText('Signature: Demo shipper',70,1260);return canvas.toDataURL('image/jpeg',.92).split(',')[1];
    });
    const open=async()=>{await button(page,'Smart Scan').first().tap();const scan=page.getByRole('dialog',{name:'BOL scanner'});await scan.waitFor();return scan;};
    let scanner=await open();await button(scanner,'Import').tap();
    await scanner.locator('input[type=file]').setInputFiles({name:'recovery-bol.jpg',mimeType:'image/jpeg',buffer:Buffer.from(encoded,'base64')});
    await scanner.getByRole('heading',{name:'Page 1 of 1',exact:true}).waitFor({timeout:60000});
    await scanner.getByText('Saved on this phone · upload to share with the office',{exact:true}).waitFor();
    await page.clock.install();await button(scanner,'Save BOL').tap();await observed(()=>calls.length===1);
    await page.clock.fastForward(46000);
    await scanner.getByRole('alert').filter({hasText:'Upload status is not confirmed'}).waitFor();
    assert.equal(await button(scanner,'Close').isEnabled(),true);
    assert.equal(calls.length,1,'the timeout does not automatically resend the upload');
    await button(scanner,'Close').tap();await button(scanner,'Save & close').tap();await scanner.waitFor({state:'hidden'});
    scanner=await open();await scanner.getByRole('heading',{name:'Page 1 of 1',exact:true}).waitFor();
    await button(scanner,'Save BOL').tap();await scanner.waitFor({state:'hidden',timeout:15000});
    assert.equal(calls.length,2);fixture.check();
    console.log('Passed stalled BOL timeout, Close/Save/reopen, exact request ID/PDF manual retry and no duplicate mutation.');
  }finally{await context.close();}
}

async function stalledStart(){
  const loadId='00000000-0000-4000-8000-000000000003';
  const operatorId='00000000-0000-4000-8000-000000000002';
  let status='staging',writes=0,holdRead=false,statusChecks=0,statusOperator=operatorId;
  const fixture=await visit(browser,{width:390,height:844},{owner:true,pickupTools:true,
    async intercept({req,url,route}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_lease_loads'){
        const single=url.searchParams.get('id')==='eq.'+loadId;
        if(single){assert.equal(url.searchParams.get('operator_id'),'eq.'+operatorId);statusChecks++;if(holdRead)return true;}
        await route.fulfill({json:[{id:loadId,operator_id:single?statusOperator:operatorId,load_number:'FIX-100',broker_name:'Fixture brokerage',
          status,load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',pickup_address:'100 Fixture Way, Chicago, IL 60601',delivery_address:'200 Fixture Way, Madison, WI 53703',
          broker_rules:{brokerEmail:'assigned@example.test'},steps:[]}]});return true;
      }
      if(name==='rr_start_my_staged_freight'){assert.deepEqual(req.postDataJSON(),{p_load_id:loadId});writes++;return true;}
      return false;
    },
  });
  const {page,context}=fixture;
  try{
    const open=async()=>{await button(page,'Add BOL').first().tap();const dialog=page.getByRole('dialog',{name:'Start load',exact:true});await dialog.waitFor();return dialog;};
    let dialog=await open();await page.clock.install();
    await button(dialog,'Start load').tap();await observed(()=>writes===1);assert.equal(statusChecks,1);
    await page.clock.fastForward(46000);await dialog.getByRole('alert').filter({hasText:'Start status is not confirmed'}).waitFor();
    assert.equal(await button(dialog,'Close').isEnabled(),true);assert.equal(await button(dialog,'Start load').isDisabled(),true);
    holdRead=true;await button(dialog,'Check start status').tap();await observed(()=>statusChecks===2);
    await page.clock.fastForward(11000);await dialog.getByRole('alert').filter({hasText:'current load status'}).waitFor();
    assert.equal(writes,1);assert.equal(await button(dialog,'Start load').isDisabled(),true);assert.equal(await button(dialog,'Close').isEnabled(),true);
    holdRead=false;status='assigned';statusOperator='00000000-0000-4000-8000-000000000099';
    await button(dialog,'Check start status').tap();
    await dialog.getByRole('alert').filter({hasText:'current load status'}).waitFor();
    assert.equal(await button(dialog,'Start load').isDisabled(),true);assert.equal(writes,1,'another operator assignment cannot confirm this workspace start');
    status='staging';statusOperator=operatorId;await button(dialog,'Check start status').tap();
    await dialog.getByRole('alert').filter({hasText:'still waiting to start'}).waitFor();
    assert.equal(await button(dialog,'Start load').isEnabled(),true);assert.equal(writes,1,'checking staging cannot itself resend Start');
    await button(dialog,'Cancel').tap();await dialog.waitFor({state:'hidden'});
    status='assigned'; // The original server operation confirms after the driver closes the dialog.
    dialog=await open();await button(dialog,'Start load').tap();await dialog.waitFor({state:'hidden'});
    assert.equal(writes,1,'reopening checks the now-assigned load without a duplicate Start');
    assert.ok(statusChecks>=5);fixture.check();
    console.log('Passed stalled Start timeout, bounded status check, available Close, staging confirmation and safe reopen without a second mutation.');
  }finally{await context.close();}
}

try{await stalledBol();await stalledStart();}finally{await browser.close();}
