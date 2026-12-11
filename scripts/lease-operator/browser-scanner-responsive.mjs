// Synthetic live camera frames and synthetic driver scope; no real writes.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:['--autoplay-policy=no-user-gesture-required']});
try{
  const fixture=await visit(browser,{width:390,height:844},{pickupTools:true,
    configureStops(stops){Object.assign(stops[0],{arrivedAt:new Date().toISOString(),terminalWorkflow:true,
      terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:new Date().toISOString(),handledAt:new Date().toISOString()},bolFiles:[]});},
    async intercept({url,route}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_pickup_mail_status'){await route.fulfill({json:{status:'ready',documentIds:[],recipient:'assigned@example.test',cc:'driver@example.test',parts:1,sentParts:0}});return true;}
      if(name==='rr_driver_stop_mail_receipts'){await route.fulfill({json:[]});return true;}
      if(name==='rr_driver_terminal_step'||name==='rr-pickup-packet')throw Error('Camera test must not complete a stop or send email.');
      return false;
    },
  });
  const {page,context}=fixture,workers=[],workerNames=[],modelRequests=[];
  page.on('worker',worker=>{
    const item={url:worker.url(),name:'',closed:false};workers.push(item);
    worker.on('close',()=>{item.closed=true;});
    // Production bundlers may use a blob URL. Read the real worker's name
    // while it is alive, without replacing its constructor or message loop.
    workerNames.push(worker.evaluate(()=>self.name).then(name=>{item.name=name;}).catch(()=>{}));
  });
  page.on('request',request=>{if(/\/operator\/doc-aligner\/|\/scanner-models\//.test(request.url()))modelRequests.push(request.url());});
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{
      const canvas=document.createElement('canvas');canvas.width=336;canvas.height=448;
      const g=canvas.getContext('2d');let count=0;
      const draw=()=>{
        g.fillStyle='#8d2867';g.fillRect(0,0,336,448);g.fillStyle='#eee';g.fillRect(40,45,256,355);
        g.fillStyle='#172432';g.font='bold 14px sans-serif';g.fillText('SYNTHETIC BOL',57,74);
        g.font='9px sans-serif';for(let row=0;row<22;row++)g.fillText('Fixture item '+(row+1)+'  Quantity 123',57,97+row*12);
        g.fillText('Signature: Demo driver',57,380);
        g.fillStyle=count++%2?'#181818':'#191919';g.fillRect(0,0,1,1);
      };
      draw();const timer=setInterval(draw,33),stream=canvas.captureStream(30);
      const stop=stream.getTracks()[0].stop.bind(stream.getTracks()[0]);
      stream.getTracks()[0].stop=()=>{clearInterval(timer);stop();};
      return stream;
    }},configurable:true});
  });
  const open=async()=>{await page.getByRole('button',{name:'Smart Scan',exact:true}).first().tap();return page.getByRole('dialog',{name:'BOL scanner',exact:true});};
  let scanner=await open();
  await scanner.locator('[data-alignment-outline]').waitFor({timeout:30000});
  await Promise.all(workerNames);
  await scanner.getByRole('button',{name:'Close camera',exact:true}).tap();
  await scanner.waitFor({state:'hidden'});
  await page.waitForTimeout(100);
  const first=workers.filter(item=>item.name==='myload-live-paper');
  assert.ok(first.length&&first.every(item=>item.closed),'closing the live camera releases its contour worker');
  scanner=await open();
  await scanner.getByRole('heading',{name:'Page 1 of 1',exact:true}).waitFor({timeout:30000});
  await scanner.getByText('Saved on this phone · upload to share with the office',{exact:true}).waitFor();
  assert.equal(modelRequests.length,0,'a detected complete paper never downloads or initializes the optional model');
  await scanner.getByRole('button',{name:'Close',exact:true}).tap();
  await scanner.getByRole('button',{name:'Save & close',exact:true}).tap();
  await scanner.waitFor({state:'hidden'});
  assert.equal(fixture.bolRequests.length,0,'the captured recovery copy remains local until the driver chooses upload');
  fixture.check();await context.close();
  console.log('Passed compiled live-camera worker, immediate close/reopen, deliberate auto capture, saved-page recovery and zero unnecessary model requests.');
}finally{await browser.close();}
