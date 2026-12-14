// Local mobile regression. visit() blocks workers and external traffic.
// The only permitted mutation changes the date in this in-memory load.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {visit} from './browser-arrival-email.mjs';

const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const office={id:id(12),carrier_user_id:id(11),workspace_kind:'carrier',company_name:'Fixture office',driver_name:'Fixture owner'};
const driver={id:id(2),carrier_user_id:id(11),workspace_kind:'leased',driver_user_id:id(1),company_name:'Prairie Transport',driver_name:'Fixture driver'};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
const reads=new Set(['rr_lease_open_driver_workspace','rr_company_office_operators','rr_company_my_offices',
  'rr_company_pending_admin_invites','rr_lease_pod_invoice_drafts','rr_company_billing_status','rr_driver_notices',
  'rr_lease_step3_pod_status','rr_driver_open_terminal_loads','rr_lease_pod_correction_loads','rr_driver_detention_stops',
  'rr_lease_driver_weekly_cost_rates','rr_driver_stop_mail_receipts','rr_lease_driver_route','rr_company_invoice_request_status',
  'rr_company_broker_watch_status','rr_company_health_status','rr_company_ai_control_status','rr_company_broker_mail_routes',
  'rr_pickup_mail_status','rr_pickup_attachments','rr_company_scan_read','rr_lease_download_chunk','rr_pod_delivery_outcomes']);

function matches(filter,value){
  if(!filter)return true;
  if(filter.startsWith('eq.'))return filter.slice(3)===value;
  if(filter.startsWith('neq.'))return filter.slice(4)!==value;
  if(filter.startsWith('in.('))return filter.slice(4,-1).split(',').includes(value);
  throw Error('Unexpected filter '+filter);
}

async function run(browser,width,leased){
  const operator=leased?driver:office,week=leased?'2026-11-30':null;
  const load={id:id(501),operator_id:operator.id,load_number:'7314',broker_name:'Lakeview Freight',gross_cents:92500,
    status:'picked_up',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',steps:[],
    pickup_at:'2026-12-01T19:00:00Z',delivery_at:'2026-12-02T19:00:00Z',updated_at:'2026-12-04T15:00:00Z',
    pickup_address:'12 Main St, Chicago, IL 60601',delivery_address:'45 State St, Madison, WI 53703',
    pickup_timezone:'America/Chicago',delivery_timezone:'America/Chicago',broker_rules:{tripMileage:{loaded:150}},
    final_pod_id:id(603),pod_received_at:'2026-12-03T18:00:00Z',actual_delivery_date:null};
  const docs=(leased?[601,602,603]:[601,602,603,604]).map(n=>({
    id:id(n),load_id:load.id,kind:'pod',file_name:'Signed-'+n+'.png',is_ready:true,is_current:true,operator_visible:true,
    storage_backend:'database',mime_type:'image/png',byte_size:png.length,sha256:createHash('sha256').update(png).digest('hex'),chunk_count:1,
  }));
  const finalIds=docs.slice(2).map(d=>d.id),proof=finalIds.at(-1),actual='2026-12-02';
  const scope={p_operator_id:operator.id,p_load_id:load.id};
  const review=()=>({operator_id:operator.id,load_id:load.id,version:load.updated_at,actual_delivery_date:load.actual_delivery_date,
    suggested_date:'2026-12-03',source:'pod',final_pod_ids:finalIds,stop_number:3,stop_count:3,locked_week:week,paid_week:week,blocked_reason:null});
  let opened=false,detailRefreshes=0,inboxRefreshes=0,reviewReads=0;
  const writes=[],unexpected=[],downloads=[];
  const fixture=await visit(browser,{width,height:width===320?680:844},{profile:'carrier',emptyLoads:true,
    beforeNavigate:({page})=>page.clock.setFixedTime(new Date('2026-12-13T17:00:00Z')),
    intercept:async({req,url,route,stops})=>{
      if(req.method()==='OPTIONS')return false;
      const name=url.pathname.split('/').at(-1),q=url.searchParams;
      const reply=async(json,status=200)=>{await route.fulfill({json,status});return true;};
      if(url.pathname==='/rest/v1/rpc/rr_company_delivery_date_review'){
        assert.equal(req.method(),'POST');
        assert.match(req.headers().authorization||'',/^Bearer /);
        const body=req.postDataJSON();
        if(!('p_date' in body)){
          assert.deepEqual(body,scope);
          reviewReads++;
          return reply(review());
        }
        assert.deepEqual(body,{...scope,p_version:load.updated_at,p_date:actual,p_proof_id:proof});
        assert.equal(load.actual_delivery_date,null);
        writes.push(body);
        if(leased&&writes.length===1){
          load.updated_at='2026-12-05T15:00:00Z';
          return reply({code:'40001',message:'Load changed. Refresh and check the final POD.'},409);
        }
        load.actual_delivery_date=body.p_date;
        load.updated_at='2026-12-13T17:00:00Z';
        return reply(review());
      }
      if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.startsWith('/rest/v1/rpc/')&&reads.has(name))){
        unexpected.push(req.method()+' '+url.pathname);
        await route.abort();return true;
      }
      if(name==='rr_company_broker_watch_status'||name==='rr_company_ai_control_status')return reply({owner:false,enabled:false});
      if(name==='rr_company_health_status')return reply({issues:[],openCount:0,verifiedRecoveries:0,lastScan:null});
      if(name==='rr_lease_open_driver_workspace'||name==='rr_company_office_operators')return reply([office,driver]);
      if(['rr_company_pending_admin_invites','rr_lease_settlements','rr_lease_pod_invoice_drafts','rr_pickup_attachments'].includes(name))return reply([]);
      if(name==='rr_lease_freight_payments')return reply(leased?[{operator_id:driver.id,week_start:week}]:[]);
      if(!opened)return false;
      if(name==='rr_company_broker_mail_routes')return reply({watchEnabled:false,brokerEmail:null,settings:{},stale:false});
      if(name==='rr_pickup_mail_status')return reply({status:'none'});
      if(name==='rr_company_invoice_request_status')return reply('invoiced');
      if(name==='rr_company_billing_status')return reply(req.postDataJSON().p_load_ids.map(load_id=>({
        load_id,status:'invoiced',revision:2,can_edit:false,invoice_number:'INV-7314',firstlineDelivery:'received',source:'outlook',
      })));
      if(name==='rr_lease_loads'){
        const rows=['operator_id','id','status','load_type'].every(key=>matches(q.get(key),load[key]))?[load]:[];
        if(rows.length&&load.actual_delivery_date){
          if(q.get('id')==='eq.'+load.id)detailRefreshes++;
          if(q.get('operator_id')?.startsWith('in.(')&&q.get('status')?.includes('picked_up'))inboxRefreshes++;
        }
        return reply(req.headers().accept?.includes('vnd.pgrst.object')?rows[0]||null:rows);
      }
      if(name==='rr_lease_documents')return reply(docs.filter(d=>['id','load_id','kind'].every(k=>matches(q.get(k),d[k]))));
      if(name==='rr_lease_driver_route')return reply([{...stops[0],doneAt:load.pickup_at,bolFiles:[]},
        ...[1,2,3].map(number=>({...stops[1],key:'delivery-'+number,number,
          pods:docs.slice(number-1,number===3?docs.length:number).map(d=>({id:d.id,name:d.file_name,original:true,attachedAt:load.pod_received_at})),
        }))]);
      if(name==='rr_lease_download_chunk'){
        assert.deepEqual(req.postDataJSON(),{p_document_id:proof,p_index:0});
        downloads.push(proof);
        return reply(png.toString('base64'));
      }
      return false;
    }});
  const {page}=fixture;
  const attention=page.locator('section[aria-label="Needs Attention"][aria-busy="false"]');
  const issue=attention.getByTestId('today-issue').filter({hasText:/Delivery date missing/i});
  const panel=page.getByRole('region',{name:'Delivery date review'});
  const date=panel.getByLabel('Actual delivery date',{exact:true});
  const save=panel.getByRole('button',{name:'Save delivery date',exact:true});
  async function fits(){
    const [client,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=client+1,'Horizontal overflow at '+width+'px');
  }
  try{
    opened=true;
    await page.getByLabel('Profile',{exact:true}).tap();
    await page.getByRole('button',{name:'Company control',exact:true}).tap();
    await issue.tap();
    await page.getByRole('heading',{name:/Load #7314.*Lakeview Freight/i}).waitFor();
    await page.getByRole('button',{name:'Open full load',exact:true}).waitFor();
    await date.waitFor();
    assert.equal(await date.inputValue(),'2026-12-03');
    if(leased)await panel.getByText(/Paid week/i).waitFor();
    else assert.equal(await panel.getByText(/Paid week/i).count(),0);
    if(leased){
      await date.fill('2026-12-07');
      await panel.getByRole('alert').filter({hasText:/another week/i}).waitFor();
      assert.ok(await save.isDisabled());
    }else{
      assert.ok(await save.isDisabled());
      const select=panel.getByLabel('Final delivery POD');
      assert.deepEqual(await select.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value).filter(Boolean)),finalIds);
      await select.selectOption(proof);
    }
    await fits();
    await panel.getByRole('button',{name:'View signed POD',exact:true}).tap();
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).tap();
    assert.deepEqual(downloads,[proof]);
    assert.deepEqual(writes,[]);
    if(leased){
      await date.fill(actual);
      await save.tap();
      await panel.getByRole('alert').filter({hasText:/changed.*refresh/i}).waitFor();
      assert.equal(load.actual_delivery_date,null);
      assert.equal(await page.getByText(/Delivery date saved/).count(),0);
      await panel.getByRole('button',{name:'Refresh delivery details'}).tap();
      await date.waitFor();
      assert.equal(await date.inputValue(),'2026-12-03');
    }
    await date.fill(actual);
    assert.ok(await save.isEnabled());
    const savedRead=page.waitForResponse(res=>{
      const url=new URL(res.url());
      return load.actual_delivery_date===actual&&url.pathname.endsWith('/rr_lease_loads')&&
        url.searchParams.get('id')==='eq.'+load.id&&res.ok();
    });
    await save.evaluate(button=>{button.click();button.click();});
    await page.getByText(/Delivery date saved/).first().waitFor();
    await savedRead;
    assert.ok(detailRefreshes>0,'Re-read this load with the saved delivery date');
    assert.equal(await save.count(),0);
    assert.equal(load.actual_delivery_date,actual);
    await fits();
    const beforeBack=inboxRefreshes;
    await page.getByRole('button',{name:'Back to overview',exact:true}).tap();
    await attention.waitFor();
    await page.getByTestId('today-driver').first().waitFor();
    await issue.waitFor({state:'hidden'});
    assert.ok(inboxRefreshes>beforeBack,'Returning to Inbox must refresh the active load list');
    assert.equal(reviewReads,leased?2:1,'Only load the review on entry and manual refresh');
    assert.equal(writes.length,leased?2:1,'Exactly one accepted save per load');
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    fixture.check();
  }catch(error){
    console.error(await page.locator('body').innerText().catch(e=>e.message),{width,writes,unexpected,detailRefreshes,inboxRefreshes});
    throw error;
  }finally{await fixture.context.close();}
}

const browser=process.env.TEST_BROWSER==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  await run(browser,320,true);
  await run(browser,390,false);
  console.log('Delivery date review passed for paid driver and owner truck with no payment week.');
}finally{await browser.close();}
