// Localhost only. visit() blocks external traffic, uses a synthetic principal
// and never forwards the rate confirmation request or any mail to a service.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {decodePDFRawStream,PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const officeEmail='nartaexpress@hotmail.com';
const example=await PDFDocument.create();
example.addPage().drawText('TEST ONLY / Practice route 3792759');
const ratecon={
  number:'3792759',broker:'Test Logistics',bol:'TEST-BOL',miles:1234,grossCents:400000,weight:14750,
  commodity:'Sample',equipment:'Van',instructions:'Test only',pdf:Buffer.from(await example.save()).toString('base64'),
  stops:[{kind:'pickup',place:'Practice shipper',address:'City, NJ',schedule:'7 AM',zone:'America/New_York'},
    ...Array.from({length:5},(_,i)=>({kind:'delivery',place:'Receiver '+(i+1),address:'Town '+(i+1)+', IL',
      schedule:(8+i)+' AM',zone:'America/Chicago'}))],
};

const button=(root,name)=>root.getByRole('button',{name,exact:true});
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
const viewport={width:375,height:667};
const enter=async page=>{
  await page.locator('summary[aria-label="Profile"]').tap();
  await button(page,'Training Demo').tap();
  const dialog=page.locator('[data-demo-driver]');
  await button(dialog,'Start demo load').waitFor();
  return dialog;
};

async function verifyPacket(packet,event,stop) {
  // An exact key check prevents To/CC/BCC, free text, or a live load id being supplied.
  assert.deepEqual(Object.keys(packet).sort(),['event','files','part','parts','stop']);
  assert.deepEqual([packet.event,packet.stop,packet.part,packet.parts],[event,stop,1,1]);
  assert.deepEqual(packet.files.map(f=>f.kind),event==='arrival'?[]:event==='pickup'?['bol','cargo','seal']:['pod']);
  for(const file of packet.files) {
    assert.deepEqual(Object.keys(file).sort(),['base64','kind','mime']);
    const bytes=Buffer.from(file.base64,'base64');
    assert.equal(bytes.toString('base64'),file.base64);
    assert.ok(bytes.length>200);
    assert.notEqual(file.base64,ratecon.pdf,'The original rate con must stay out of the email.');
    if (['cargo','seal'].includes(file.kind)) {
      assert.equal(file.mime,'image/jpeg');
      assert.equal(bytes.subarray(0,3).toString('hex'),'ffd8ff');
      continue;
    }
    assert.equal(file.mime,'application/pdf');
    const pdf=await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(),stop===0?2:1);
    if (stop>0) {
      // Check the receiver printed on the page itself, not just its file label.
      const streams=pdf.getPage(0).node.Contents();
      const drawing=streams.asArray().map(ref=>
        Buffer.from(decodePDFRawStream(pdf.context.lookup(ref)).decode()).toString('latin1')).join('');
      const text=[...drawing.matchAll(/<([a-f0-9]+)>/ig)].map(m=>Buffer.from(m[1],'hex').toString('latin1')).join(' ');
      assert.ok(text.includes(ratecon.stops[stop].place));
      assert.ok(text.includes('DELIVERY '+stop+' OF 5'));
      assert.ok(text.includes(ratecon.number));
      for(let i=1;i<=5;i++) if(i!==stop) assert.ok(!text.includes('Receiver '+i),'POD crossed delivery stops.');
    }
  }
}

async function practice() {
  const packets=[],blocked=[];
  let active=false,reads=0,allowSend=false,allowRead=false;
  const fixture=await visit(browser,viewport,{
    profile:'carrier',officeEmail,
    async intercept({req,url,route}) {
      const api=url.pathname.startsWith('/api/') || url.hostname.endsWith('.supabase.co');
      if(!api || req.method()==='OPTIONS') return false;
      if(req.method()==='POST' && url.pathname==='/rest/v1/rpc/rr_my_demo_ratecon') {
        if(!allowRead) blocked.push('Unrequested test load');
        if(req.postDataJSON()?.p_with_pdf!==true) blocked.push('Rate con requested without the preview PDF');
        ++reads;allowRead=false;
        await route.fulfill({json:ratecon});return true;
      }
      if(req.method()==='POST' && url.pathname==='/functions/v1/rr-demo-mail'){
        if(!allowSend || !active) blocked.push('Unrequested test email');
        allowSend=false;
        packets.push(req.postDataJSON());
        await route.fulfill({json:{status:'accepted'}});return true;
      }
      if(!active || req.method()==='GET' || ['rr_company_my_offices','rr_driver_notices','rr_driver_detention_stops'].includes(url.pathname.split('/').pop())) return false;
      blocked.push(req.method()+' '+url.pathname);
      await route.abort();return true;
    },
  });
  const {page,context,stops}=fixture;
  const before=structuredClone(stops);
  try {
    const dialog=await enter(page);
    active=true;
    const tap=name=>button(dialog,name).tap();
    const layout=async stage=>{
      assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false,'Horizontal overflow at '+stage);
      assert.equal(await dialog.locator('a[href^="tel:"],a[href^="mailto:"],a[href^="https:"]').count(),0);
      assert.doesNotMatch(await dialog.innerText(),/FIX-100|assigned@example\.test|driver@example\.test|broker@example\.test/i);
      if (process.env.QA_SCREEN_DIR) await page.screenshot({path:process.env.QA_SCREEN_DIR+'/demo-office-'+stage+'.png'});
    };
    await page.evaluate(()=>{
      window.demoLeaks=[];
      window.open=()=>{window.demoLeaks.push('open');return null;};
      Object.defineProperty(navigator,'share',{configurable:true,value:async()=>window.demoLeaks.push('share')});
      for(const [proto,methods] of [[Storage.prototype,['setItem']],[IDBObjectStore.prototype,['put','add']]]){
        for(const key of methods){
          const original=proto[key];
          proto[key]=function(...args){
            if(/3792759|practice shipper|demo-pod-delivery|demo-office-load|demo-load-001|test-bol/i.test(JSON.stringify(args))) window.demoLeaks.push(key);
            return original.apply(this,args);
          };
        }
      }
    });
    const dispatch=async(event,stop,next)=>{
      const n=packets.length;
      const checkIn=event==='arrival';
      const action=checkIn?'Check in & email Narta':'Send test to Narta';
      await button(dialog,action).waitFor();
      assert.ok((await dialog.innerText()).includes(officeEmail));
      assert.equal(n,stop*2+(checkIn?0:1),'Preview and file selection cannot send a message.');
      allowSend=true;
      await tap(action);
      await next.waitFor();
      assert.equal(packets.length,n+1);
      await verifyPacket(packets[n],event,stop);
      assert.deepEqual(blocked,[]);
    };
    assert.equal(reads,0);
    allowRead=true;
    await tap('Test Narta email');
    await button(dialog,'View test rate con').waitFor();
    assert.equal(reads,1);
    assert.match(await dialog.locator(':scope > header').innerText(),/\[TEST\].*Narta email only/i);
    assert.ok((await dialog.innerText()).includes(officeEmail));
    const route=dialog.getByRole('list',{name:'Test route'}).getByRole('listitem');
    assert.equal(await route.count(),6);
    for (const [i,stop] of ratecon.stops.entries()) assert.ok((await route.nth(i).innerText()).includes(stop.place));
    await layout('ratecon');
    await tap('View test rate con');
    const pdf=page.getByRole('dialog',{name:'TEST-Rate-Con-3792759.pdf',exact:true});
    await pdf.getByRole('img',{name:'Page 1 of 1'}).waitFor({timeout:30000});
    await button(pdf,'Close').tap();
    await tap('Start test load');
    await tap('Arrive at shipper');
    await dispatch('arrival',0,button(dialog,'Loading done'));
    await tap('Loading done');
    await tap('Use sample BOL');
    await dialog.locator('[data-pickup-saved="bol"]').waitFor();
    await tap('Continue to photos');
    await tap('Use sample photos');
    await dialog.locator('[data-pickup-saved="cargo"]').waitFor();
    await dialog.locator('[data-pickup-saved="seal"]').waitFor();
    await tap('Review & send');
    await button(dialog,'Send test to Narta').waitFor();
    await layout('pickup');
    await dispatch('pickup',0,button(dialog,'Arrive at receiver'));
    for(let stop=1;stop<=5;stop++) {
      await tap('Arrive at receiver');
      await dispatch('arrival',stop,button(dialog,'Unloading done'));
      await tap('Unloading done');
      await button(dialog,'Use sample POD').waitFor();
      const pod=dialog.locator('[data-demo-delivery="3"]');
      const rows=pod.locator('[data-delivery-saved="pod"]');
      assert.equal(await rows.count(),0,'A new delivery starts with an empty POD list.');
      assert.equal(await button(pod,'Undo').count(),0,'Removed pages do not carry over from the previous stop.');
      assert.ok(await button(pod,'Review delivery').isDisabled());
      for (const name of ['Smart Scan','Take Photo','Import File']) await button(pod,name).locator('svg').waitFor();
      await tap('Use sample POD');
      await rows.locator('img[data-pickup-thumb="ready"]').waitFor({timeout:30000});
      await pod.getByText(/1 page saved · 1 PDF\b/).waitFor();
      if(stop===1) {
        await tap('Remove POD 1');
        assert.ok(await button(pod,'Review delivery').isDisabled());
        await tap('Undo');
      }
      await tap('Preview POD 1');
      const preview=page.getByRole('dialog',{name:'Demo-POD-Delivery-'+stop+'.pdf',exact:true});
      await preview.getByRole('img',{name:'Page 1 of 1'}).waitFor({timeout:30000});
      await button(preview,'Close').tap();
      await tap('Review delivery');
      await button(dialog,'Send test to Narta').waitFor();
      assert.ok((await dialog.innerText()).includes('Delivery '+stop+' of 5'));
      if(stop===1 || stop===5) await layout('delivery-'+stop);
      await dispatch('delivery',stop,stop===5?dialog.getByRole('heading',{name:'Demo complete',exact:true}):button(dialog,'Arrive at receiver'));
    }
    await layout('done');
    assert.equal(new Set(packets.flatMap(p=>p.files.map(f=>f.base64))).size,8);
    await tap('Reset demo');
    await button(dialog,'Start demo load').waitFor();
    assert.match(await dialog.locator(':scope > header').innerText(),/No live emails/i);
    assert.doesNotMatch(await dialog.innerText(),/Practice shipper|Receiver [1-5]|Demo-POD-Delivery/i);
    await tap('Start demo load');
    await tap('Arrive at shipper');
    await button(dialog,'Confirm arrival').waitFor();
    assert.equal(await button(dialog,'Check in & email Narta').count(),0,'Reset must always turn off test sending.');
    await tap('Exit demo');
    await dialog.waitFor({state:'hidden'});
    active=false;
    await page.getByText('No assigned loads.',{exact:true}).first().waitFor();
    assert.equal(packets.length,12);
    assert.equal(reads,1);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(stops,before);
    assert.equal(context.pages().length,1);
    assert.equal(fixture.arrivals(),0);
    for(const requests of [fixture.completions,fixture.bolRequests,fixture.attachmentRequests,fixture.reviewRequests,fixture.podMailRequests]) assert.deepEqual(requests,[]);
    assert.deepEqual(await page.evaluate(()=>[...window.demoLeaks,...(window.fixtureHandoffs||[])]),[]);
    fixture.check();
    console.log('Office demo passed: one test rate con, six check-ins, one pickup, five distinct signed PODs, no live changes.');
  } catch(error) {
    console.error({reads,blocked,sent:packets.map(p=>[p.event,p.stop])},(await page.locator('body').innerText()).slice(0,2200));
    throw error;
  } finally {await context.close();}
}

try {
  await practice();
  for(const profile of [undefined,'carrier']) {
    const fixture=await visit(browser,viewport,{profile});
    try {
      const dialog=await enter(fixture.page);
      assert.equal(await button(dialog,'Test Narta email').count(),0,'Test mail cannot appear for other users.');
      await button(dialog,'Exit demo').tap();
      fixture.check();
    } finally {await fixture.context.close();}
  }
} finally {await browser.close();}
