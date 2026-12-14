// Synthetic office history only. visit() blocks external traffic and workers.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';
const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const office={id:id(12),carrier_user_id:id(11),workspace_kind:'carrier',company_name:'Fixture office',driver_name:'Fixture owner'};
const driver={id:id(2),carrier_user_id:id(11),workspace_kind:'leased',driver_user_id:id(1),company_name:'Prairie Transport',driver_name:'Fixture driver'};
const echoId=id(9999),activeId=id(10000),zone='America/Chicago',eastern='America/New_York';
const steps=[
  {kind:'pickup',title:'Pickup 1',at:null,schedule:'12/13/2026 7:00–8:00 AM ET'},
  {kind:'delivery',title:'Delivery 1',at:null,schedule:'12/15/2026 7:00–9:00 AM ET'},
];
const activeRoute=steps.map(step=>({...step,key:step.kind+'-1',number:1,zone:eastern,
  doneAt:step.kind==='pickup'?'2026-12-13T15:36:00Z':null}));
const rows=Array.from({length:225},(_,n)=>({id:id(1000+n),operator_id:driver.id,load_number:'HIST-'+n,
  broker_name:'Older freight',status:'closed',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',steps:[],
  pickup_at:'2026-12-01T10:00:00Z',delivery_at:'2026-12-02T15:00:00Z',actual_delivery_date:'2026-12-02',
  updated_at:'2026-12-14T01:00:00Z',pickup_timezone:zone,delivery_timezone:zone,gross_cents:100000,
  pickup_address:'Chicago, IL',delivery_address:'Detroit, MI'}));
rows.push({...rows[0],id:echoId,load_number:'70299718',broker_name:'Echo',status:'delivered',gross_cents:200000,
  pickup_at:null,delivery_at:'2026-12-11T21:30:00Z',actual_delivery_date:'2026-12-11',
  pod_received_at:'2026-12-11T22:07:42Z',updated_at:'2026-12-12T10:00:00Z'});
rows.push({...rows[0],id:activeId,load_number:'258740',status:'assigned',steps,
  broker_name:'Lange Logistics Inc Chicago',pickup_address:'Immokalee, FL',delivery_address:'West Deptford, NJ',gross_cents:280000,
  pickup_at:null,delivery_at:null,actual_delivery_date:null,pickup_timezone:eastern,delivery_timezone:eastern,
  updated_at:'2026-12-11T16:40:42Z'});
rows.push({...rows[0],id:id(10001),load_number:'1602505',status:'delivered',actual_delivery_date:'2026-12-13',
  pickup_at:'2026-12-09T12:00:00Z',delivery_at:'2026-12-12T15:00:00Z',pod_received_at:'2026-12-13T20:00:00Z'});
rows.push({...rows[0],id:id(20000),load_number:'TEST-cancelled',status:'cancelled',cancelled_at:'2026-12-14T01:00:00Z'});
const readOnly=new Set(['rr_company_my_offices','rr_company_office_operators','rr_company_pending_admin_invites','rr_lease_open_driver_workspace',
  'rr_lease_pod_invoice_drafts','rr_lease_driver_route','rr_company_invoice_request_status','rr_company_billing_status',
  'rr_driver_notices','rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_driver_stop_mail_receipts',
  'rr_lease_pod_correction_loads','rr_driver_detention_stops','rr_company_broker_watch_status','rr_company_health_status','rr_company_ai_control_status']);
const matches=(filter,value)=>!filter||(filter.startsWith('in.')?filter.slice(4,-1).split(',').includes(String(value)):filter===`eq.${value}`);
const browser=process.env.TEST_BROWSER==='webkit'?await webkit.launch():await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  for(const width of [320,390,430]){
    let opened=false;
    const unexpected=[],historyPages=[];
    const {page,context,check}=await visit(browser,{width,height:844},{profile:'carrier',intercept:async({req,url,route})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').pop(),params=url.searchParams;
      const reply=async json=>{await route.fulfill({json});return true;};
      if(!['GET','HEAD'].includes(req.method())&&!readOnly.has(name)){
        unexpected.push(req.method()+' '+url.pathname);await route.abort();return true;
      }
      if(name==='rr_company_broker_watch_status'||name==='rr_company_ai_control_status')return reply({owner:false,enabled:false});
      if(name==='rr_company_health_status')return reply({issues:[],openCount:0,verifiedRecoveries:0,lastScan:null});
      if(name==='rr_lease_open_driver_workspace'||name==='rr_company_office_operators')return reply([office,driver]);
      if(name==='rr_company_pending_admin_invites'||name==='rr_lease_settlements')return reply([]);
      if(name==='rr_lease_freight_payments'){
        assert.equal(req.method(),'GET');
        assert.equal(params.get('operator_id'),'in.('+office.id+','+driver.id+')');
        assert.equal(params.get('select'),'operator_id,week_start,paid_at,payment_amount_cents');
        assert.equal(params.get('limit'),'100');
        return reply([]);
      }
      if(!opened)return false;
      if(name==='rr_lease_loads'){
        let selected=rows.filter(row=>['operator_id','id','status'].every(key=>matches(params.get(key),row[key])));
        const order=params.get('order')||'';
        selected.sort(order.startsWith('id')?(a,b)=>a.id.localeCompare(b.id):(a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at)||a.id.localeCompare(b.id));
        const offset=Number(params.get('offset')||0),limit=Number(params.get('limit')||selected.length);
        if(order.startsWith('id'))historyPages.push([offset,limit]);
        selected=selected.slice(offset,offset+limit);
        if(!params.get('select')?.split(',').includes('steps'))selected=selected.map(({steps,...row})=>row);
        return reply(req.headers().accept?.includes('vnd.pgrst.object')?selected[0]||null:selected);
      }
      if(name==='rr_company_billing_status')return reply(req.postDataJSON().p_load_ids.map(load_id=>({load_id,
        status:load_id===echoId?'invoiced':'none',revision:0,can_edit:false,
        ...(load_id===echoId?{source:'outlook',firstlineDelivery:'failed',invoice_number:'NEX-ECHO'}:{})})));
      if(name==='rr_lease_driver_route')return reply(req.postDataJSON().p_load_id===activeId?activeRoute:[]);
      if(name==='rr_lease_documents'||name==='rr_lease_pod_invoice_drafts')return reply([]);
      return false;
    }});
    try{
      opened=true;
      await page.getByLabel('Profile',{exact:true}).tap();
      await page.getByRole('button',{name:'Company control',exact:true}).tap();
      const driverRow=page.getByTestId('today-driver').filter({hasText:driver.driver_name});
      await driverRow.getByText(/#258740/).waitFor();
      assert.doesNotMatch(await driverRow.innerText(),/Dec 11/);
      await driverRow.tap();
      const loadRows=page.getByRole('button',{name:/Load #/});
      const active=loadRows.first(),delivered=loadRows.nth(1),echo=loadRows.nth(2);
      await echo.getByText('Invoice email failed',{exact:true}).waitFor();
      const activeText=await active.innerText();
      assert.match(activeText,/Load #258740 ·/);
      assert.match(activeText,/Active/);
      assert.match(activeText,/Pickup\s+Dec 13\s*→\s*Delivery\s+Dec 15/);
      assert.doesNotMatch(activeText,/Dec 11|Updated/);
      assert.ok(await active.evaluate(row=>row.scrollWidth<=row.clientWidth+1),`Route dates fit at ${width}px`);
      assert.match(await delivered.innerText(),/Load #1602505 ·[\s\S]*Delivered\s+Dec 13/);
      assert.match(await echo.innerText(),/Load #70299718 · Echo/);
      assert.match(await echo.innerText(),/Completed[\s\S]*Invoice email failed/);
      assert.match(await echo.innerText(),/\$2,000/);
      assert.equal(await echo.locator('time').getAttribute('datetime'),'2026-12-11');
      assert.equal(await echo.locator('time').getAttribute('aria-label'),'Delivered Dec 11, 2026');
      assert.equal(await loadRows.count(),25);
      assert.deepEqual(historyPages,[[0,200],[200,200]],'Read the complete history before display pagination');
      assert.equal(await page.getByText('228 loads',{exact:true}).count(),1);
      if(process.env.COMPANY_SCREENSHOTS){
        await mkdir(process.env.COMPANY_SCREENSHOTS,{recursive:true});
        await page.screenshot({path:join(process.env.COMPANY_SCREENSHOTS,'load-order-'+width+'.png')});
      }
      const seen=[];
      for(let n=0;n<10;n++){
        seen.push(...await loadRows.locator('strong').allTextContents());
        const next=page.getByRole('button',{name:'Next',exact:true});
        if(await next.count()===0||!await next.isEnabled())break;
        await next.tap();
      }
      assert.equal(seen.length,228);assert.equal(new Set(seen).size,228);
      assert.ok(seen.every(text=>!text.includes('TEST-cancelled')));
      assert.deepEqual(historyPages,[[0,200],[200,200]],'Switching pages does not reread or reorder history');
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
      assert.ok(overflow<=1,`No horizontal overflow at ${width}px`);
      assert.deepEqual(unexpected,[]);
      check();
      console.log(`PASS company route dates and completed-load order ${width}px, 228 rows, no writes`);
    }finally{await context.close();}
  }
}finally{await browser.close();}
