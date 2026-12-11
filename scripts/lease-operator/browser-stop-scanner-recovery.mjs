// Synthetic phone fixture. No production data, email, or stop mutation is allowed.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const output=process.env.STOP_SCANNER_SCREENSHOTS;
try {
  const fixture=await visit(browser,{width:390,height:844},{pickupTools:true,retryBol:true,
    configureStops(stops){Object.assign(stops[0],{arrivedAt:new Date().toISOString(),terminalWorkflow:true,
      terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:new Date().toISOString(),handledAt:new Date().toISOString()},bolFiles:[]});},
    async intercept({req,url,route}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_pickup_mail_status'){await route.fulfill({json:{status:'ready',documentIds:[],recipient:'assigned@example.test',cc:'driver@example.test',parts:1,sentParts:0}});return true;}
      if(name==='rr_driver_stop_mail_receipts'){await route.fulfill({json:[]});return true;}
      if(name==='rr_driver_terminal_step'||name==='rr-pickup-packet'){throw Error('Scanner review must not complete a stop or send email.');}
      return false;
    },
  });
  const {page,context}=fixture;
  await context.addInitScript(()=>Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{throw new DOMException('Fixture photo import','NotAllowedError');}}}));
  await page.evaluate(()=>Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{throw new DOMException('Fixture photo import','NotAllowedError');}}}));
  const images=await page.evaluate(()=>[1,2,3].map(number=>{
    const canvas=document.createElement('canvas');canvas.width=1400;canvas.height=1800;
    const g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,1400,1800);g.fillStyle='#14283d';
    g.font='bold 70px sans-serif';g.fillText('BOL FIX-100 · Page '+number,80,140);
    g.font='34px sans-serif';for(let i=0;i<24;i++)g.fillText('Fixture shipping item '+(i+1)+' — Quantity '+number,80,250+i*48);
    g.font='48px sans-serif';g.fillText('Signature: DEMO SHIPPER',80,1630);
    return canvas.toDataURL('image/jpeg',.94).split(',')[1];
  }));
  const open=async()=>{
    await button(page,'Smart Scan').first().tap();
    const scan=page.getByRole('dialog',{name:'BOL scanner'});
    await scan.waitFor();return scan;
  };
  const saveShot=async name=>{if(output){await mkdir(output,{recursive:true});await page.screenshot({path:join(output,name+'.png')});}};
  let scanner=await open();
  await scanner.getByRole('button',{name:'Capture mode: Automatic. Switch to Manual',exact:true}).tap();
  await scanner.getByRole('button',{name:'Capture mode: Manual. Switch to Automatic',exact:true}).waitFor();
  await button(scanner,'Import').tap();
  await scanner.locator('input[type=file]').setInputFiles(images.map((data,i)=>({name:'fixture-page-'+(i+1)+'.jpg',mimeType:'image/jpeg',buffer:Buffer.from(data,'base64')})));
  await scanner.getByRole('heading',{name:'Page 1 of 3',exact:true}).waitFor({timeout:60000});
  await scanner.getByText('Saved on this phone · upload to share with the office',{exact:true}).waitFor();
  assert.equal(await scanner.getByRole('button',{name:/^Select page /}).count(),3);
  await button(scanner,'Review all').tap();
  await scanner.getByRole('region',{name:'All scanned pages'}).waitFor();
  assert.equal(await scanner.getByRole('region',{name:'All scanned pages'}).getByRole('button',{name:/Page \d/}).count(),3);
  await saveShot('scanner-contact-sheet-390');
  await page.setViewportSize({width:390,height:500});
  const scroll=await scanner.getByRole('region',{name:'All scanned pages'}).evaluate(node=>{node.scrollTop=node.scrollHeight;return node.scrollTop;});
  assert.ok(scroll>0,'The contact sheet scrolls when a short phone viewport requires it.');
  await page.setViewportSize({width:390,height:844});
  await button(scanner,'Return to page review').tap();
  await button(scanner,'Retake page 1').waitFor();
  await button(scanner,'Close').tap();
  await button(scanner,'Save & close').tap();
  await scanner.waitFor({state:'hidden'});
  scanner=await open();
  await scanner.getByRole('heading',{name:'Page 1 of 3',exact:true}).waitFor();
  await saveShot('scanner-restored-390');
  await button(scanner,'Add more').tap();
  await scanner.getByRole('button',{name:'Capture mode: Manual. Switch to Automatic',exact:true}).waitFor();
  await button(scanner,'Review (3)').tap();
  await page.reload();
  await button(page,'Resume saved BOL scan').tap();
  scanner=page.getByRole('dialog',{name:'BOL scanner'});
  await scanner.waitFor({timeout:30000});
  await scanner.getByRole('heading',{name:'Page 1 of 3',exact:true}).waitFor({timeout:30000});
  await button(scanner,'Save BOL').tap();
  await scanner.locator('[role=alert]').waitFor({timeout:60000});
  assert.equal(fixture.bolRequests.length,1,'The interrupted upload reaches the synthetic endpoint once.');
  const firstId=fixture.bolRequests[0];
  await page.reload();
  await button(page,'Resume saved BOL scan').tap();
  scanner=page.getByRole('dialog',{name:'BOL scanner'});
  await scanner.waitFor({timeout:30000});
  await scanner.getByRole('heading',{name:'Page 1 of 3',exact:true}).waitFor({timeout:30000});
  await button(scanner,'Save BOL').tap();
  await scanner.waitFor({state:'hidden',timeout:60000});
  assert.equal(fixture.bolRequests.length,2);
  assert.equal(fixture.bolRequests[1],firstId,'Reopening reuses the exact upload request ID and the fixture verifies identical PDF bytes.');
  scanner=await open();
  await button(scanner,'Import').waitFor();
  assert.equal(await scanner.getByRole('button',{name:/^Select page /}).count(),0,'Acknowledged pages do not reappear as an unfinished scan.');
  await scanner.getByRole('button',{name:'Close camera',exact:true}).tap();
  await scanner.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'The 390px driver workspace has no horizontal overflow.');
  fixture.check();
  console.log('Passed durable scanner reopen, exact PDF/id retry, contact-sheet scrolling, capture preference and confirmed cleanup.');
  await context.close();
} finally {await browser.close();}
