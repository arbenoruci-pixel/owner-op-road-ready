// Run only against a local build. visit() intercepts all external calls;
// the generated documents, accounts and assignment receipts are synthetic.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
import {tqlRatePages,tqlCdiPages} from './tql-rate-fixture.mjs';

const playwright=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {chromium}=playwright.chromium?playwright:playwright.default;
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(11),driver=id(2),loadId=id(401),documentId=id(402);
const operators=[
  {id:id(12),workspace_kind:'carrier',carrier_user_id:owner,driver_user_id:null,company_name:'Fixture office',driver_name:'Fixture owner'},
  {id:driver,workspace_kind:'leased',carrier_user_id:owner,driver_user_id:id(1),company_name:'Fixture carrier',driver_name:'Fixture driver'},
];

async function source(pages,name){
  const pdf=await PDFDocument.create({updateMetadata:false});
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  for(const page of pages){
    const sheet=pdf.addPage([612,792]);
    for(const {text,box} of page.observations[0].lines){
      const size=Math.min(11,box.width*612/font.widthOfTextAtSize(text,1));
      sheet.drawText(text,{font,size,x:box.x*612,y:(1-box.y)*792-size});
    }
  }
  return {name,mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())};
}

const rate=await source(tqlRatePages(),'synthetic-rate.pdf');
const cdi=await source(tqlCdiPages(),'synthetic-instructions.pdf');
const mismatch=await source(tqlCdiPages({po:'78129999'}),'synthetic-other-load.pdf');
const assigned=[],learned=[],unexpectedWrites=[];
let storedLoad=null,storedDocument=null;
const launchArgs=process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[];
assert.ok(Array.isArray(launchArgs)&&launchArgs.every(arg=>typeof arg==='string'));
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:launchArgs});
let office;
try{
  office=await visit(browser,{width:375,height:812},{profile:'carrier',emptyLoads:true,
    intercept:async({req,url,route})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').pop();
      const reply=async data=>{await route.fulfill({json:data});return true;};
      if(name==='rr_company_office_operators')return reply(operators);
      if(name==='rr_company_pending_admin_invites')return reply([]);
      if(name==='rr_company_rate_layout')return reply(null);
      if(name==='rr_company_rate_check'){
        assert.equal(req.postDataJSON().p_claim,false,'No paid AI check is requested by opening a PDF.');
        return reply({state:'missing'});
      }
      if(name==='rr_company_learn_rate_layout'){
        learned.push(req.postDataJSON());
        return reply(true);
      }
      if(name==='rr_company_assign_ratecon'){
        const args=req.postDataJSON();
        assigned.push(args);
        assert.equal(args.p_operator_id,driver);
        assert.equal(args.p_broker,'TQL');
        assert.equal(args.p_load_number,'78123456');
        assert.equal(args.p_fields.gross_cents,145000);
        assert.equal(args.p_fields.delivery_at,null);
        assert.equal(args.p_fields.pickup_number,'DEMO-202612-0102');
        assert.match(args.p_fields.steps.find(stop=>stop.kind==='delivery').schedule,/NEED TO SET/);
        const bytes=Buffer.from(args.p_base64,'base64');
        assert.equal(createHash('sha256').update(bytes).digest('hex'),args.p_sha256);
        const pdf=await PDFDocument.load(bytes);
        assert.equal(pdf.getPageCount(),3);
        storedLoad={id:loadId,operator_id:driver,status:'assigned',load_number:args.p_load_number,
          broker_name:args.p_broker,gross_cents:args.p_fields.gross_cents};
        storedDocument={id:documentId,load_id:loadId,kind:'ratecon',is_ready:true,is_current:true,
          operator_visible:true,sha256:args.p_sha256,byte_size:bytes.length};
        return reply({loadId,documentId,operatorId:driver,loadNumber:args.p_load_number,
          sha256:args.p_sha256,status:'assigned'});
      }
      if(name==='rr_lease_loads')return reply(url.searchParams.has('id')?storedLoad:[]);
      if(name==='rr_lease_documents'&&url.searchParams.get('id')==='eq.'+documentId)return reply(storedDocument);
      if(url.pathname.startsWith('/api/')&&req.method()!=='GET'){
        unexpectedWrites.push(req.method()+' '+url.pathname);
        await route.abort();return true;
      }
      return false;
    },
  });
  const {page}=office;
  page.setDefaultTimeout(18000);
  await page.getByLabel('Profile',{exact:true}).tap();
  await page.getByRole('button',{name:'Company control',exact:true}).tap();
  const importer=page.getByRole('region',{name:'Rate confirmation import'});
  await importer.waitFor();
  const picker=importer.getByLabel('Rate confirmation PDF',{exact:true});
  assert.equal(await picker.getAttribute('multiple'),'');

  // A mixed selection fails before presenting an assignable form.
  await picker.setInputFiles([rate,mismatch]);
  await importer.getByRole('alert').filter({hasText:'different TQL PO numbers'}).waitFor();
  assert.equal(await importer.getByLabel('Load number',{exact:true}).count(),0);
  assert.equal(assigned.length,0);

  // Select the CDI first to exercise the order-independent reader in the UI.
  await picker.setInputFiles([cdi,rate]);
  await importer.getByLabel('Load number',{exact:true}).waitFor();
  assert.equal(await importer.getByLabel('Broker',{exact:true}).inputValue(),'TQL');
  assert.equal(await importer.getByLabel('Load number',{exact:true}).inputValue(),'78123456');
  assert.equal(await importer.getByLabel('Total carrier rate (USD)',{exact:true}).inputValue(),'1450.00');
  assert.equal(await importer.locator('[name="pickup"]').inputValue(),'110 Sample Blvd, Hainesport, NJ 08036');
  assert.equal(await importer.locator('[name="delivery"]').inputValue(),'220 Example Dr. STE 4, Amherst, NY 14228');
  assert.equal(await importer.locator('[name="pu"]').inputValue(),'DEMO-202612-0102');
  assert.equal(await importer.locator('[name="deliveryAt"]').inputValue(),'');
  assert.match(await importer.locator('[name="deliveryWindow"]').inputValue(),/NEED TO SET/);
  await importer.getByText('2 source PDFs · All original pages included',{exact:true}).waitFor();
  await importer.getByRole('button',{name:'Open combined PDF',exact:true}).tap();
  await page.getByRole('dialog').getByRole('img',{name:'Page 3 of 3',exact:true}).waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).tap();
  const dimensions=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(dimensions.scroll<=dimensions.width+1,'The phone form has no horizontal overflow.');
  if(process.env.COMPANY_SCREENSHOTS){
    await mkdir(process.env.COMPANY_SCREENSHOTS,{recursive:true});
    await page.screenshot({path:join(process.env.COMPANY_SCREENSHOTS,'tql-packet-review-phone.png'),fullPage:true});
  }
  await importer.locator('select[name="operatorId"]').selectOption(driver);
  await importer.getByRole('button',{name:'Assign to driver',exact:true}).tap();
  await importer.getByRole('status').filter({hasText:'Load #78123456 assigned to Fixture driver. PDF packet verified.'}).waitFor();
  assert.equal(assigned.length,1);
  assert.ok(learned.length<=1);
  assert.deepEqual(unexpectedWrites,[]);
  assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
  office.check();
  console.log('Passed mobile TQL pair selection, mismatched-PO rejection, editable fields, pending appointment, PDF preview and single mocked assignment.');
}catch(error){
  if(office)console.error(await office.page.locator('body').innerText(),{assignments:assigned.length,unexpectedWrites});
  throw error;
}finally{
  await office?.context.close();
  await browser.close();
}
