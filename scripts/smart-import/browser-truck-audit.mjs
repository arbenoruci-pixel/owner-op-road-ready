import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {baseState,seed,setupRoutes,snapshot} from '../v110434/browserFixture.mjs';

// Uses only synthetic data and the existing isolated account fixture.
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
try {
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,serviceWorkers:'block'});
  await setupRoutes(context);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const state=baseState();
  state.driver.truck='228';
  state.formByDay={'2026-07-22':{truck:'228',miles:75}};
  state.testInstructionStore={loads:[{id:'audit-sample',loadNo:'EXAMPLE-513',pickupDate:'2026-07-22',deliveryDate:'2026-07-23',origin:'Sample',destination:'Example'}],documents:[],fuel:[],expenses:[],maintenance:[],settlements:[]};
  await seed(page,state,[]);
  const before=await snapshot(page);
  await page.evaluate(()=>{
    const user=JSON.parse(localStorage.getItem('owner-op-prototype-auth-v1')).user.id;
    localStorage.setItem('owner-op-account-data-owner-v1',user);
  });
  await page.getByRole('button',{name:'My month',exact:true}).click();
  await page.getByRole('button',{name:'Open truck audit'}).click();
  const audit=page.getByRole('main',{name:'Truck audit'});
  await audit.getByRole('heading',{name:'Truck audit'}).waitFor();
  await audit.getByLabel('Audit truck').selectOption('228');
  await audit.getByLabel('Audit quarter').selectOption('3');
  await audit.getByRole('button',{name:'Review applicability'}).click();
  await audit.getByRole('button',{name:'I use an ELD exception and keep RODS'}).click();
  await audit.getByRole('button',{name:'Save applicability'}).click();
  await audit.getByText('Applicability saved.',{exact:true}).waitFor();
  await audit.getByRole('button',{name:'Review loads'}).click();
  await audit.getByLabel('Show loads').selectOption('unassigned');
  await audit.getByText('Load EXAMPLE-513',{exact:true}).click();
  await audit.getByRole('button',{name:'Assign to truck 228'}).click();
  await audit.getByRole('button',{name:'Confirm truck 228'}).click();
  await audit.getByLabel('Show loads').selectOption('quarter');
  await audit.getByText('Load EXAMPLE-513',{exact:true}).waitFor();
  await audit.getByRole('button',{name:'Compare gateway and logbook miles'}).click();
  await audit.getByText(/Waiting for both sources/).first().waitFor();
  for(const width of [320,390,820]){
    await page.setViewportSize({width,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No overflow at '+width);
  }
  const after=await snapshot(page);
  for(const key of ['eventsByDay','formByDay','signatureByDay','certifyStatus'])assert.deepEqual(after[key],before[key],key);
  assert.deepEqual(errors,[]);
  console.log('PASS — Home → My month → Truck audit, saved applicability, reviewed load assignment, unavailable gateway, mobile widths and unchanged logbook.');
}finally{await browser.close();}
