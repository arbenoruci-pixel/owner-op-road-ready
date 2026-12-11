// Synthetic scanner draft inside the real pickup Files wizard. No live documents or writes.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const output=process.env.STOP_SCANNER_OUTLINE_SCREENSHOTS;
const corners=[{x:.14,y:.18},{x:.84,y:.15},{x:.9,y:.85},{x:.1,y:.88}];

try {
  const fixture=await visit(browser,{width:390,height:844},{pickupTools:true,
    configureStops(stops){Object.assign(stops[0],{arrivedAt:new Date().toISOString(),terminalWorkflow:true,
      terminalRules:{sendDocument:true,awaitBrokerOk:false},terminalProgress:{checkedInAt:new Date().toISOString(),handledAt:new Date().toISOString()},bolFiles:[]});},
    async intercept({req,url,route}){
      const name=url.pathname.split('/').at(-1);
      if(name==='rr_pickup_mail_status'){await route.fulfill({json:{status:'ready',documentIds:[],recipient:'assigned@example.test',cc:'driver@example.test',parts:1,sentParts:0}});return true;}
      if(name==='rr_driver_stop_mail_receipts'){await route.fulfill({json:[]});return true;}
      if(name==='rr_driver_terminal_step'||name==='rr-pickup-packet')throw Error('Outline review must not complete a stop or send email.');
      if(req.method()==='POST' && /\/api\/operator\/(bol|pod)/.test(url.pathname))throw Error('Outline review must not upload a document.');
      return false;
    },
  });
  const {page,context}=fixture;
  await page.evaluate(async corners=>{
    const draftPages=[];
    for(const [index,[width,height]] of [[1200,1600],[1600,1200]].entries()){
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const g=canvas.getContext('2d');g.fillStyle='#5a3461';g.fillRect(0,0,width,height);
      g.beginPath();corners.forEach((p,i)=>g[i?'lineTo':'moveTo'](p.x*width,p.y*height));g.closePath();g.fillStyle='#fff';g.fill();
      g.fillStyle='#14283d';g.font='bold 48px sans-serif';g.fillText('SYNTHETIC BOL '+(index+1),width*.22,height*.3);
      g.font='30px sans-serif';for(let row=0;row<8;row++)g.fillText('Fixture shipping item '+(row+1),width*.22,height*(.4+row*.04));
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const file={__stopDocumentBlob:true,blob,name:'outline-fixture-'+(index+1)+'.png',type:'image/png',lastModified:1};
      draftPages.push({original:file,preview:file,width,height,corners:null,rotation:0,needsReview:true,
        hasSuggestedCrop:true,partialPage:false,suggestedCorners:corners,smallPrintReview:false,issue:''});
    }
    const request=indexedDB.open('road-ready-stop-documents-v1',1);
    const db=await new Promise((resolve,reject)=>{
      request.onupgradeneeded=()=>{
        const database=request.result;
        if(!database.objectStoreNames.contains('pending'))database.createObjectStore('pending',{keyPath:'key'}).createIndex('scope','scope',{unique:false});
        if(!database.objectStoreNames.contains('drafts'))database.createObjectStore('drafts',{keyPath:'scope'});
      };
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('drafts','readwrite');
      tx.objectStore('drafts').put({
        scope:JSON.stringify(['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','pickup-1','pickup']),
        value:{pages:draftPages,waiting:[],selected:0,failedIndex:null,replaceIndex:null,uploadBatch:null},updatedAt:Date.now(),
      });
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });
    db.close();
  },corners);
  await page.reload();
  await button(page,'Resume saved BOL scan').tap();
  let scanner=page.getByRole('dialog',{name:'BOL scanner'});
  await scanner.waitFor({timeout:30000});
  await scanner.getByRole('heading',{name:'Page 1 of 2',exact:true}).waitFor({timeout:30000});
  const verify=async label=>{
    const paper=button(scanner,'Enlarge selected page');
    await paper.locator('img').evaluate(image=>image.decode());
    await page.waitForTimeout(100);
    if(output){await mkdir(output,{recursive:true});await page.screenshot({path:join(output,label+'.png')});}
    const metrics=await paper.evaluate((node,corners)=>{
      const image=node.querySelector('img'),svg=node.querySelector('svg'),polygon=svg.querySelector('polygon');
      const frame=node.getBoundingClientRect(),rect=svg.getBoundingClientRect(),img=image.getBoundingClientRect();
      const scale=Math.min(img.width/image.naturalWidth,img.height/image.naturalHeight);
      const imageBox={x:img.x+(img.width-image.naturalWidth*scale)/2,y:img.y+(img.height-image.naturalHeight*scale)/2,
        width:image.naturalWidth*scale,height:image.naturalHeight*scale};
      const matrix=polygon.getScreenCTM();
      const actual=Array.from(polygon.points,point=>{const mapped=new DOMPoint(point.x,point.y).matrixTransform(matrix);return {x:mapped.x,y:mapped.y};});
      const expected=corners.map(point=>({x:imageBox.x+point.x*imageBox.width,y:imageBox.y+point.y*imageBox.height}));
      return {frame:{x:frame.x,y:frame.y,width:frame.width,height:frame.height},svg:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},actual,expected,imageBox,
        icons:[...node.closest('dialog').querySelectorAll('footer svg')].map(icon=>icon.getBoundingClientRect().width)};
    },corners);
    for(const name of ['x','y','width','height'])assert.ok(Math.abs(metrics.frame[name]-metrics.svg[name])<1.5,
      label+': outline '+name+' must cover the photo frame, got '+JSON.stringify(metrics));
    metrics.expected.forEach((expected,i)=>{
      assert.ok(Math.hypot(expected.x-metrics.actual[i].x,expected.y-metrics.actual[i].y)<1.5,
        label+': corner '+(i+1)+' must overlay the same position on the contained image, got '+JSON.stringify(metrics));
    });
    assert.ok(metrics.icons.every(width=>width>0&&width<=28),label+': footer icons retain icon size.');
    assert.ok(metrics.imageBox.width>60&&metrics.imageBox.height>60,label+': review keeps a usable page preview.');
    console.log(label+': full-size outline agrees with all four photo corners.');
  };
  await verify('outline-portrait-390');
  for(const [label,viewport] of [['outline-short-390',{width:390,height:500}],['outline-phone-landscape',{width:844,height:390}]]){
    await page.setViewportSize(viewport);await verify(label);
  }
  await page.setViewportSize({width:390,height:844});
  await scanner.getByRole('button',{name:'Select page 2 · Check scan',exact:true}).tap();
  await verify('outline-landscape-page-390');
  await button(scanner,'Close').tap();await button(scanner,'Save & close').tap();await scanner.waitFor({state:'hidden'});
  await button(page,'Smart Scan').first().tap();scanner=page.getByRole('dialog',{name:'BOL scanner'});
  await scanner.getByRole('heading',{name:'Page 2 of 2',exact:true}).waitFor();
  await verify('outline-reopened');
  await page.reload();await button(page,'Resume saved BOL scan').tap();scanner=page.getByRole('dialog',{name:'BOL scanner'});
  await scanner.getByRole('heading',{name:'Page 2 of 2',exact:true}).waitFor({timeout:30000});
  await verify('outline-after-reload');
  fixture.check();
  assert.equal(fixture.bolRequests.length,0,'Viewing and recovering suggested edges must not upload a document.');
  console.log('Passed saved scanner outline alignment at portrait, short and landscape phone sizes, landscape page, reopen and reload.');
  await context.close();
}finally{await browser.close();}
