// Synthetic mobile checks against the actual locally built operator route.
// visit() blocks all unmocked external requests. No production credentials or records.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {visit} from './browser-arrival-email.mjs';
import {readStoredZip} from '../v110431/chunkedZip.js';

const {chromium,webkit}=await import('playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(11),driver=id(2),carrier=id(12);
const bytes=Buffer.from('%PDF-1.4\nSynthetic qualification original\n%%EOF');
const hash=createHash('sha256').update(bytes).digest('hex');
const privateNote='PRIVATE-FIXTURE-REVIEW-NOT-FOR-DEFAULT-AUDIT';
const evidence={id:id(801),operator_id:driver,requirement:'cdl',uploaded:true,decision:'rejected',
 file_name:'qualification-original.pdf',mime_type:'application/pdf',byte_size:bytes.length,sha256:hash,
 object_path:driver+'/'+id(801),wallet_document_id:null,asset_id:null,event_id:null,note:privateNote};
const operators=[{id:carrier,workspace_kind:'carrier',carrier_user_id:owner,driver_name:'Fixture owner',company_name:'Fixture office'},
 {id:driver,workspace_kind:'leased',carrier_user_id:owner,driver_user_id:id(1),driver_name:'Fixture driver',company_name:'Fixture carrier'}];
const q={id:id(802),quarter_start:'2026-07-01',quarter_end:'2026-09-30',source_revision:9,
 source_updated_at:'2026-10-01T18:00:00Z',captured_at:'2026-10-02T18:00:00Z',day_count:1,
 calendar_days:92,absent_days:['2026-07-02'],marked_certified_days:1,days_with_events:1};
const backup={format:'road_ready_owner_logbook_quarter_source_v1',source_revision:9,stored_day_count:1,records:{'["day","driver_primary","2026-07-01"]':{certifyStatus:'Certified',eventsByDay:[]}}};
const local=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000');
assert.ok(['localhost','127.0.0.1'].includes(local.hostname),'Fixture must use localhost.');

function mock(office){
 const requests=[];
 const uploaded=new Map();
 const writes=[];
 const entries=office?[evidence]:[];
 async function intercept({req,url,route}){
  if(!url.hostname.endsWith('.supabase.co'))return false;
  const name=url.pathname.split('/').pop();
  if(req.method()==='OPTIONS')return false;
  const reply=async data=>{await route.fulfill({json:data});return true;};
  // Existing DOCS/PAY reads are legitimate for a driver and remain synthetic.
  if(['rr_lease_settlements','rr_lease_settlement_totals','rr_lease_wallet_documents','rr_lease_wallet_requirements','rr_lease_adjustments'].includes(name)&&req.method()==='GET')return reply([]);
  if(['rr_lease_driver_weekly_cost_rates','rr_lease_maintenance_receipt_history'].includes(name)&&req.method()==='POST')return reply([]);
  if(name==='rr_lease_open_driver_workspace'&&office)return reply(operators);
  if(name==='rr_lease_operators'&&office&&req.method()==='GET')return reply([]);
  if(name==='rr_compliance_summary'){
   const args=req.postDataJSON();assert.ok(office?[carrier,driver].includes(args.p_operator_id):args.p_operator_id===driver);
   requests.push(name);
   return reply({entries:args.p_operator_id===driver?entries.map(e=>({...e,uploaded:e.id===id(801)||uploaded.has(e.object_path)})):[],conditions:[],wallet:[],sources:{},service_history:null,office});
  }
  if(name==='rr_compliance_deadlines'){requests.push(name);return reply([]);}
  if(name==='rr_compliance_smart_sources'){assert.ok(office);assert.equal(req.postDataJSON().p_operator_id,carrier);requests.push(name);return reply({legacy_wallet:[],logbook:{last_day:'2026-12-06',saved_days:5,certified_days:4,revision:9},loads:[],maintenance_count:1,ucr_candidates:[]});}
  if(name==='rr_compliance_learning'){assert.ok(office);const a=req.postDataJSON();assert.equal(a.p_operator_id,carrier);assert.equal(a.p_action,'lookup');requests.push(name);return reply({rule_version:a.p_version,approved_at:new Date().toISOString(),priorities:a.p_issues.map(x=>({code:x.code,rationale:'verify_before_change'}))});}
  if(name==='rr_compliance_quarter_backup'){
   assert.ok(office);assert.equal(req.postDataJSON().p_operator_id,carrier);
   requests.push(name);return reply(req.postDataJSON().p_id?backup:[q]);
  }
  if(name==='rr_compliance_evidence'&&req.method()==='POST'){
   assert.ok(office);
   const row=req.postDataJSON();assert.equal(row.operator_id,driver);assert.equal(row.requirement,'hos_archive');
   entries.push({...row,object_path:row.operator_id+'/'+row.id,uploaded:false,decision:null});
   writes.push(name);await route.fulfill({status:201,body:''});return true;
  }
  if(url.pathname.includes('/storage/v1/object/')&&url.pathname.includes('/rr-compliance-private/')){
   assert.ok(office,'Driver must never read this fixture office original.');
   const path=decodeURIComponent(url.pathname.split('/rr-compliance-private/')[1]);
   if(req.method()==='POST'){
    const entry=entries.find(e=>e.object_path===path);assert.ok(entry);assert.equal(entry.requirement,'hos_archive');
    // Storage client may use multipart FormData. No bytes reach a live storage API.
    uploaded.set(path,true);writes.push('storage-upload');return reply({Key:'rr-compliance-private/'+path});
   }
   assert.equal(req.method(),'GET');assert.equal(path,evidence.object_path);
   await route.fulfill({status:200,body:bytes,contentType:'application/pdf'});return true;
  }
  if(name.startsWith('rr_compliance_')){assert.fail('Unexpected compliance API '+req.method()+' '+name);}
  return false;
 }
 return {intercept,requests,writes,entries,uploaded};
}
async function noHorizontalOverflow(page){
 const width=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,view:document.documentElement.clientWidth}));
 assert.ok(width.scroll<=width.view+2,'Horizontal overflow: '+JSON.stringify(width));
}
async function driverScenario(browser,width){
 const m=mock(false);
 const f=await visit(browser,{width,height:844},{profile:'driver',emptyLoads:true,intercept:m.intercept});
 try{
  const page=f.page;
  assert.equal(m.requests.length,0,'Compliance should not load before its section opens.');
  await page.getByRole('navigation',{name:'Operator tabs'}).getByRole('button',{name:'DOCS',exact:true}).click();
  const section=page.locator('summary').filter({hasText:/^My Compliance$/});
  await section.click();
  await page.getByRole('heading',{name:'My Compliance',exact:true}).waitFor();
  await page.getByText('No recorded due dates within 60 days.',{exact:false}).waitFor();
  assert.equal(await page.getByText('Internal logbook checks',{exact:true}).count(),0);
  assert.equal(await page.getByText('DOT audit · requested records',{exact:true}).count(),0);
  assert.equal(await page.getByText('Quarterly ELD Log Import',{exact:true}).count(),0);
  assert.equal(await page.getByRole('heading',{name:'Smart compliance · private owner review'}).count(),0);
  await noHorizontalOverflow(page);
  assert.deepEqual(m.writes,[]);
  f.check();
 }finally{await f.context.close();}
}
async function officeScenario(browser,width){
 const m=mock(true);
 const f=await visit(browser,{width,height:844},{profile:'carrier',emptyLoads:true,intercept:m.intercept});
 try{
  const page=f.page;
  assert.equal(m.requests.length,0,'Office compliance should be lazy.');
  await page.locator('summary').filter({hasText:/^Profile$/}).click();
  await page.getByRole('button',{name:'Company control',exact:true}).click();
  await page.getByRole('button',{name:'Office tools',exact:true}).click();
  await page.getByRole('button',{name:'DOT Compliance',exact:true}).click();
  const section=page.getByRole('heading',{name:'Compliance Control',exact:true});
  await section.waitFor();
  const selection=page.getByRole('combobox',{name:'Compliance driver',exact:true});
  await selection.waitFor({state:'visible'});
  await selection.selectOption(carrier);
  await page.getByRole('heading',{name:'Smart compliance · private owner review'}).waitFor();
  await page.getByRole('button',{name:'Check my records',exact:true}).click();
  await page.getByText('Approved advice reused from memory.',{exact:false}).waitFor();
  assert.ok(m.requests.includes('rr_compliance_learning'));
  await page.getByRole('button',{name:'Check my records',exact:true}).click();
  await page.getByText('Approved advice reused from memory.',{exact:false}).waitFor();
  assert.equal(m.requests.filter(x=>x==='rr_compliance_learning').length,2);
  const archive=page.locator('details').filter({has:page.locator('summary').filter({hasText:/^My logbook · automatic quarterly archive$/})}).last();
  await archive.locator(':scope > summary').click();
  await archive.getByText('Review coverage',{exact:true}).first().waitFor();
  const dl1=page.waitForEvent('download');
  await archive.getByRole('button',{name:'Download saved source',exact:true}).first().click();
  const file1=await dl1;
  assert.deepEqual(JSON.parse(await readFile(await file1.path(),'utf8')),backup);
  await selection.selectOption(driver);
  await section.waitFor();
  const imports=page.locator('details').filter({has:page.locator('summary').filter({hasText:/^Quarterly ELD Log Import/})}).last();
  await imports.locator(':scope > summary').click();
  const raw1=Buffer.from('fixture log export A'),raw2=Buffer.from('fixture log export B');
  await imports.locator('input[type=file]').setInputFiles([{name:'logs-a.txt',mimeType:'text/plain',buffer:raw1},{name:'logs-b.txt',mimeType:'text/plain',buffer:raw2}]);
  await page.locator('summary').filter({hasText:/^Quarterly ELD Log Import/}).waitFor();
  await page.waitForFunction(()=>document.body.innerText.includes('Fixture driver'),null,{timeout:10000});
  for(let i=0;i<50&&m.uploaded.size<2;i++)await new Promise(r=>setTimeout(r,100));
  assert.equal(m.uploaded.size,2,'Both original files must be saved.');
  assert.deepEqual(m.entries.filter(e=>e.requirement==='hos_archive').map(e=>e.sha256).sort(),[raw1,raw2].map(b=>createHash('sha256').update(b).digest('hex')).sort());
  const exportPanel=page.locator('details').filter({has:page.locator('summary').filter({hasText:/^DOT audit · requested records$/})}).last();
  await exportPanel.locator(':scope > summary').click();
  await exportPanel.getByLabel('From',{exact:true}).fill('2026-01-01');
  await exportPanel.getByLabel('Through',{exact:true}).fill('2026-12-01');
  await exportPanel.getByLabel('CDL',{exact:true}).check();
  await exportPanel.getByRole('button',{name:'Prepare selected records',exact:true}).click();
  await exportPanel.getByText(/1 original files/).waitFor();
  const dl2=page.waitForEvent('download');
  await exportPanel.getByRole('button',{name:/Download ZIP 1/}).click();
  const file2=await dl2;
  const zip=await readStoredZip(new Blob([await readFile(await file2.path())]));
  const index=await zip.get('document-index.json').blob.text();
  assert.ok(!index.includes(privateNote));assert.ok(!index.includes('"decision"'));
  const manifest=JSON.parse(index).documents;
  assert.equal(manifest.length,1,'Rejected original must still be exported.');
  assert.deepEqual(Buffer.from(await zip.get(manifest[0].path).blob.arrayBuffer()),bytes);
  assert.ok(![...zip.keys()].some(k=>/finding|review-history/i.test(k)));
  await noHorizontalOverflow(page);
  assert.deepEqual(m.writes,['rr_compliance_evidence','storage-upload','rr_compliance_evidence','storage-upload']);
  f.check();
 }catch(error){console.error('Synthetic office screen on failure:\n'+(await f.page.locator('body').innerText()).slice(0,4500));throw error;}finally{await f.context.close();}
}
for(const [name,engine,width] of [['Android Chromium',chromium,320],['iPhone WebKit',webkit,390]]){
 const browser=await engine.launch({headless:true});
 try{await driverScenario(browser,width);await officeScenario(browser,width);console.log(name+' compliance fixture passed');}
 finally{await browser.close();}
}
