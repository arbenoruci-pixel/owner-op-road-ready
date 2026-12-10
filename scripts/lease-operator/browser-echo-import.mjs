// Local-only browser regression. All accounts, saved checks and assignment
// receipts are fixtures; visit() intercepts every external request.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {visit} from './browser-arrival-email.mjs';
import {echoRatePages} from './echo-rate-fixture.mjs';
import {readCompanyRate} from '../../app/operator/companyRateReader.js';
import {AI_EXTRACTION_VERSION} from '../../lib/reader-ai/extraction.js';
import {ratePageLabels} from '../../app/operator/ratePageMemory.js';

const playwright=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const {chromium}=playwright.chromium?playwright:playwright.default;
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname),'Use a local RoadReady build.');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(11),driver=id(2),loadId=id(501),documentId=id(502);
const hash=data=>createHash('sha256').update(data).digest('hex');
const operators=[
  {id:id(12),workspace_kind:'carrier',carrier_user_id:owner,driver_user_id:null,company_name:'Fixture office',driver_name:'Fixture owner'},
  {id:driver,workspace_kind:'leased',carrier_user_id:owner,driver_user_id:id(1),company_name:'Fixture carrier',driver_name:'Fixture driver'},
];

async function pdfSource(pages,name){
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

const first=await pdfSource(echoRatePages(),'synthetic-echo-first.pdf');
const second=await pdfSource(echoRatePages('98992334','1,100.00','PX-789, P-5544','DL-100'),'synthetic-echo-second.pdf');
const partialPages=echoRatePages();
partialPages[0].observations[0].lines.find(line=>line.text==='ORDER 88440012').text='Load # 88440012';
const partial=await pdfSource(partialPages,'synthetic-echo-label-review.pdf');
const partialReading=await readCompanyRate(new File([partial.buffer],partial.name,{type:'application/pdf'}));
assert.equal(partialReading.loadNumber,'','The label-review fixture must need the explicit suggested load number.');

const savedChecks=new Map();
for(const [i,text] of partialReading.pageText.entries()){
  const quote='Load # 88440012',start=text.indexOf(quote);
  const officeKey=hash(JSON.stringify(['company-rate-office-v1',AI_EXTRACTION_VERSION,owner,hash(partial.buffer),i+1]));
  const spans=start<0?[]:[[Object.keys(ratePageLabels).indexOf('loadNumber'),start,quote.length,quote.indexOf('88440012'),8]];
  savedChecks.set(officeKey,{textHash:hash(text),omitted:false,spans});
}

const assigned=[],learned=[],checks=[],unexpectedWrites=[];
let activeOriginal=second,storedLoad=null,storedDocument=null;
const launchArgs=process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[];
assert.ok(Array.isArray(launchArgs)&&launchArgs.every(arg=>typeof arg==='string'));
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,args:launchArgs});
let office;
try{
  office=await visit(browser,{width:390,height:844},{profile:'carrier',emptyLoads:true,
    intercept:async({req,url,route})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').pop();
      const reply=async data=>{await route.fulfill({json:data});return true;};
      if(name==='rr_company_office_operators')return reply(operators);
      if(name==='rr_company_pending_admin_invites')return reply([]);
      if(name==='rr_company_rate_layout')return reply(null);
      if(name==='rr_company_rate_check'){
        const args=req.postDataJSON();
        checks.push(args);
        assert.equal(args.p_claim,false,'Opening and applying saved evidence must never request a paid AI check.');
        const result=savedChecks.get(args.p_key);
        return reply(result?{state:'ready',result}:{state:'missing'});
      }
      if(name==='rr_company_learn_rate_layout'){
        learned.push(req.postDataJSON());
        return reply(true);
      }
      if(name==='rr_company_assign_ratecon'){
        const args=req.postDataJSON();
        assigned.push(args);
        assert.equal(args.p_operator_id,driver);
        assert.equal(args.p_broker,'Echo Global Logistics');
        assert.equal(args.p_load_number,'98992334');
        assert.equal(args.p_fields.gross_cents,110000);
        assert.equal(args.p_fields.pickup_at,null,'A pickup window is not an appointment.');
        assert.equal(args.p_fields.delivery_at,'2027-01-06T21:30:00.000Z');
        assert.equal(args.p_fields.pickup_number,'PX-789, P-5544');
        assert.match(args.p_fields.steps.find(stop=>stop.kind==='pickup').schedule,/13:00.*15:00/);
        const original=Buffer.from(args.p_base64,'base64');
        assert.deepEqual(original,activeOriginal.buffer,'Assignment retains the exact uploaded original.');
        assert.equal(args.p_sha256,hash(original));
        assert.equal((await PDFDocument.load(original)).getPageCount(),2);
        storedLoad={id:loadId,operator_id:driver,status:'assigned',load_number:args.p_load_number,
          broker_name:args.p_broker,gross_cents:args.p_fields.gross_cents};
        storedDocument={id:documentId,load_id:loadId,kind:'ratecon',is_ready:true,is_current:true,
          operator_visible:true,sha256:args.p_sha256,byte_size:original.length};
        return reply({loadId,documentId,operatorId:driver,loadNumber:args.p_load_number,sha256:args.p_sha256,status:'assigned'});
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
  page.setDefaultTimeout(20000);
  await page.getByLabel('Profile',{exact:true}).tap();
  await page.getByRole('button',{name:'Company control',exact:true}).tap();
  const importer=page.getByRole('region',{name:'Rate confirmation import'});
  await importer.waitFor();
  const picker=importer.getByLabel('Rate confirmation PDF',{exact:true});
  const field=name=>importer.locator('[name="'+name+'"]');
  const open=async source=>{
    await picker.setInputFiles(source);
    await importer.getByLabel('Load number',{exact:true}).waitFor();
  };
  const cancel=()=>importer.getByRole('button',{name:'Cancel',exact:true}).tap();

  // Two independently generated documents must read their own fields.
  await open(first);
  for(const [name,value] of Object.entries({broker:'Echo Global Logistics',loadNumber:'88440012',gross:'3125.75',
    pickup:'123 Test Ave, ALBANY, NY 12201',delivery:'456 Test Blvd, INDIANAPOLIS, IN 46201',pu:'PX-123',del:'DL-456',
    pickupAt:'',pickupTz:'America/New_York',deliveryAt:'2027-01-06T16:30',deliveryTz:'America/Indiana/Indianapolis'}))
    assert.equal(await field(name).inputValue(),value,name);
  assert.match(await field('steps').inputValue(),/\$500 late fee/);
  assert.match(await field('pickupWindow').inputValue(),/13:00.*15:00/);
  assert.equal(await field('detention').inputValue(),'','Unspecified detention terms remain empty.');
  assert.equal(assigned.length,0);
  await cancel();

  // A saved source-linked check is usable without a new model request.
  await open(partial);
  await importer.getByRole('combobox',{name:'Page to check'}).selectOption('1');
  const apply=importer.getByRole('button',{name:'Use suggestions in empty fields',exact:true});
  await apply.waitFor();
  assert.equal(await field('loadNumber').inputValue(),'');
  await field('broker').fill('Reviewed broker name');
  await field('gross').fill('');
  await apply.tap();
  await importer.getByRole('status').filter({hasText:'Filled 1 empty field.'}).waitFor();
  assert.equal(await field('loadNumber').inputValue(),'88440012');
  assert.equal(await field('broker').inputValue(),'Reviewed broker name');
  assert.equal(await field('gross').inputValue(),'','An intentionally cleared field stays empty.');
  await field('loadNumber').fill('');
  await apply.tap();
  await importer.getByRole('status').filter({hasText:'No supported empty fields to fill.'}).waitFor();
  assert.equal(await field('loadNumber').inputValue(),'','A user-cleared suggestion stays empty.');
  await cancel();

  // Optional private original smoke: expectations stay outside the repository.
  // The bytes are read only by this localhost fixture and never assigned.
  if(process.env.ECHO_IMPORT_PDF){
    assert.ok(process.env.ECHO_IMPORT_EXPECTED,'Supply a private JSON object of expected input values.');
    const expected=JSON.parse(await readFile(process.env.ECHO_IMPORT_EXPECTED,'utf8'));
    const source={name:basename(process.env.ECHO_IMPORT_PDF),mimeType:'application/pdf',buffer:await readFile(process.env.ECHO_IMPORT_PDF)};
    await open(source);
    for(const [name,value] of Object.entries(expected))assert.equal(await field(name).inputValue(),value,name);
    if(process.env.COMPANY_SCREENSHOTS){
      await mkdir(process.env.COMPANY_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:join(process.env.COMPANY_SCREENSHOTS,'echo-original-import-phone.png'),fullPage:true});
    }
    await cancel();
    console.log('Private original auto-filled every independently supplied expected field.');
  }

  await open(second);
  for(const [name,value] of Object.entries({loadNumber:'98992334',gross:'1100.00',pu:'PX-789, P-5544',del:'DL-100'}))
    assert.equal(await field(name).inputValue(),value,name);
  const dimensions=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(dimensions.scroll<=dimensions.width+1,'The phone form fits the viewport.');
  await field('operatorId').selectOption(driver);
  await importer.getByRole('button',{name:'Assign to driver',exact:true}).tap();
  await importer.getByRole('status').filter({hasText:'Load #98992334 assigned to Fixture driver. Original PDF verified.'}).waitFor();
  assert.equal(assigned.length,1,'One explicit assignment creates exactly one receipt.');
  assert.equal(learned.length,1,'Verified Echo assignment teaches field anchors.');
  assert.ok(checks.length>0);
  assert.deepEqual(unexpectedWrites,[]);
  assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
  office.check();
  console.log('Passed phone Echo autofill, fresh values, saved AI field application, preserved edits, original bytes, one assignment and verified receipt.');
}catch(error){
  if(office)console.error(await office.page.locator('body').innerText(),{assignments:assigned.length,unexpectedWrites});
  throw error;
}finally{
  await office?.context.close();
  await browser.close();
}
