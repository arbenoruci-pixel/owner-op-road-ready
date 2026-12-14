// Test the driver's PAY tab against localhost with synthetic identity and PDF.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const operator=id(2);
const pdf=await PDFDocument.create();
pdf.addPage([400,550]).drawText('Draft | Fixture office | $2,374.88 net',{x:25,y:500,size:15});
const bytes=Buffer.from(await pdf.save());
const doc={operator_id:operator,id:id(74),title:'Draft | Nov 23, 2026 – Nov 29, 2026 | $2,374.88 net',
  slot_key:'settlement.2026-11-23.freight-office',file_name:'Weekly-Settlement-Fixture.pdf',
  category:'other',mime_type:'application/pdf',byte_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
  chunk_count:1,revision:1,is_ready:true,is_current:true};
const ledger={operator_id:operator,settlement_id:id(45),week_start:'2026-11-23',status:'draft',load_count:0,
  invoice_gross_cents:0,fee_eligible_gross_cents:0,lumper_reimbursement_cents:0,credit_cents:0,
  estimated_net_cents:-22053,verified_net_cents:0,net_cents:null,negative_balance_cents:22053};

async function run(browser,width){
  const downloads=[];
  const fixture=await visit(browser,{width,height:width===320?680:844},{profile:'driver',intercept:async({url,req,route})=>{
    if(req.method()==='OPTIONS')return false;
    const name=url.pathname.split('/').at(-1),q=url.searchParams;
    const reply=async json=>{await route.fulfill({json});return true;};
    if(name==='rr_lease_freight_payments'){
      assert.equal(req.method(),'GET');
      assert.equal(q.get('operator_id'),'eq.'+operator);
      return reply([]);
    }
    if(['rr_lease_week_load_preview','rr_lease_week_work_index','rr_pickup_mail_status','rr_broker_driver_requirements_for_load'].includes(name))return reply([]);
    if(name==='rr_lease_wallet_download_chunk'){
      assert.deepEqual(req.postDataJSON(),{p_document_id:doc.id,p_index:0});
      downloads.push(doc.id);return reply(bytes.toString('base64'));
    }
    if(name==='rr_lease_wallet_documents'){
      assert.equal(q.get('operator_id'),'eq.'+operator);
      if(q.get('category')!=='eq.other')return reply([]);
      assert.equal(q.get('is_ready'),'eq.true');
      assert.equal(q.get('is_current'),'eq.true');
      assert.equal(q.get('mime_type'),'eq.application/pdf');
      if(q.has('id')){assert.equal(q.get('id'),'eq.'+doc.id);return reply(doc);}
      return reply([doc]);
    }
    if(name==='rr_lease_settlement_totals'){
      assert.equal(q.get('operator_id'),'eq.'+operator);return reply([ledger]);
    }
    if(['v_driver_ledger_entries','rr_lease_cost_reviews','rr_lease_settlements','rr_lease_adjustments','rr_lease_driver_weekly_cost_rates'].includes(name))return reply([]);
    return false;
  }});
  const {page}=fixture;
  try{
    await page.clock.setFixedTime(new Date(width===320?'2026-11-25T16:00:00Z':'2026-12-01T16:00:00Z'));
    if(width===320)await page.evaluate(()=>{
      Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{}});
      Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>true});
    });
    await page.getByRole('button',{name:'PAY',exact:true}).tap();
    const row=page.getByRole('button',{name:/Draft from office/});
    await row.waitFor();
    assert.match(await row.innerText(),/\$2,374\.88/);
    assert.equal(await page.locator('button[data-unread]').count(),1);
    assert.equal(await row.getAttribute('data-unread'),'true');
    assert.equal(downloads.length,0);
    await row.tap();
    const dialog=page.getByRole('dialog',{name:/Nov 23/});
    await dialog.getByRole('img',{name:'Page 1 of 1'}).waitFor();
    assert.equal(await dialog.getByRole('link',{name:'Save PDF'}).getAttribute('download'),doc.file_name);
    if(width===320)await dialog.getByRole('button',{name:'Share PDF'}).waitFor();
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(downloads,[doc.id]);
    await dialog.getByRole('button',{name:'Week details'}).tap();
    await page.getByRole('button',{name:'View settlement PDF'}).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/220\.53|Weekly breakdown|Awaiting settlement/);
    await page.getByRole('button',{name:'Back to Pay'}).tap();
    assert.equal(await row.getAttribute('data-unread'),'false');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    fixture.check();
    console.log('Passed shared office draft, single driver week, direct PDF and save at '+width+'px');
  }catch(e){console.error(await page.locator('body').innerText());throw e;}
  finally{await fixture.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{for(const width of [320,390])await run(browser,width);}finally{await browser.close();}
