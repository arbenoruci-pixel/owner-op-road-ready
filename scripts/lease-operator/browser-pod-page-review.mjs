// Local driver fixture only. Import generated photos and discard without uploading.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const output=process.env.COMPANY_SCREENSHOTS;
try{
  const fixture=await visit(browser,{width:375,height:812});
  const page=fixture.page;
  const scans=await page.evaluate(()=>{
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{throw new DOMException('Use photo import','NotAllowedError');}}});
    return [1,2,3].map(number=>{
      const canvas=document.createElement('canvas');
      const uncertain=number===2;
      const scale=uncertain?1:2;
      canvas.width=1000*scale;canvas.height=1300*scale;
      const g=canvas.getContext('2d');
      g.scale(scale,scale);
      g.fillStyle=uncertain?'#e3e5e3':'#233146';g.fillRect(0,0,canvas.width,canvas.height);
      if(!uncertain){g.fillStyle='#fdfcf7';g.fillRect(70,60,860,1180);}
      g.fillStyle=uncertain?'#c6cac8':'#0c1f33';
      g.font='bold 36px sans-serif';g.fillText('Delivery receipt   /   Page '+number,114,150);
      g.font='22px sans-serif';
      for(let line=0;line<20;line++)g.fillText('Sample line '+(line+1)+'         Product code               Quantity',114,220+line*46);
      return canvas.toDataURL('image/jpeg',.94).split(',')[1];
    });
  });
  const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
  try{
    await button(page,'Add POD').first().tap();
    const delivery=page.getByRole('dialog',{name:'Choose delivery for POD'});
    await delivery.getByRole('button',{name:/Delivery 1/}).tap();
    await button(page,'Scan POD').first().tap();
    const scanner=page.getByRole('dialog',{name:'POD scanner'});
    await button(scanner,'Import').tap();
    await scanner.locator('input[type=file]').setInputFiles(scans.map((data,i)=>({
      name:'fixture-'+(i+1)+'.jpg',mimeType:'image/jpeg',buffer:Buffer.from(data,'base64'),
    })));
    await scanner.getByRole('heading',{name:'Page 1 of 3'}).waitFor({timeout:30000});
    const flagged=scanner.getByRole('button',{name:/^Select page 2 · Check scan/});
    const jump=scanner.getByRole('button',{name:/^Check page 2\b/});
    await flagged.waitFor();
    assert.equal(await flagged.getAttribute('aria-pressed'),'false');
    assert.equal(await button(scanner,'Upload POD').isEnabled(),true);
    if(output){
      await mkdir(output,{recursive:true});
      await page.screenshot({path:join(output,'check-page-before.png')});
    }
    await jump.tap();
    await scanner.getByRole('heading',{name:'Page 2 of 3'}).waitFor();
    assert.equal(await flagged.getAttribute('aria-pressed'),'true');
    assert.equal(await scanner.getByRole('button',{name:/^Select page /}).count(),3);
    assert.equal(await button(scanner,'Upload POD').isEnabled(),true);
    if(output)await page.screenshot({path:join(output,'check-page-after.png')});
    await button(scanner,'Close').tap();
    await button(scanner,'Discard scan').tap();
    await scanner.waitFor({state:'hidden'});
    fixture.check();
    console.log('Passed multi-page POD review, flagged page selection and discard without upload.');
  }catch(error){console.error(await page.locator('body').innerText());throw error;}
}finally{await browser.close();}
