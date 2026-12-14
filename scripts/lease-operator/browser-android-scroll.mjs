// Local-only Android touch regression. Accounts and all server data are synthetic.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';

const imported=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const {chromium}=imported.default||imported;
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname),'Use a local RoadReady server.');
const output=process.env.ANDROID_SCROLL_SCREENSHOTS;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(91),now=Date.now(),at=offset=>new Date(now+offset*60000).toISOString();
const operators=['Alex Miller','Maya Flores','Owen Reed'].map((driver_name,i)=>({
  id:id(21+i),workspace_kind:i?'leased':'carrier',carrier_user_id:owner,
  driver_user_id:i?id(81+i):null,driver_name,company_name:'Synthetic Transport '+(i+1),
}));
const loads=operators.map((operator,i)=>({
  id:id(101+i),operator_id:operator.id,load_type:'FREIGHT',load_number:'SCROLL-'+(i+1),
  broker_name:'Example Freight',status:'assigned',billing_channel:'FIRSTLINE_FACTORED',
  gross_cents:130000,pickup_address:'100 Fixture Road, Chicago, IL 60601',
  delivery_address:'500 Receiving Drive, Madison, WI 53703',pickup_at:at(-180),delivery_at:at(1440),
  pickup_timezone:'America/Chicago',delivery_timezone:'America/Chicago',updated_at:at(-10),
  broker_rules:{brokerEmail:'assigned@example.test'},steps:[],
}));
const docs=loads.map((load,i)=>({id:id(201+i),load_id:load.id,kind:'bol',is_ready:true,is_current:true,
  operator_visible:true,file_name:'pickup-'+(i+1)+'.pdf',mime_type:'application/pdf',created_at:at(-120)}));
const routes=new Map(loads.map((load,i)=>[load.id,[
  {key:'pickup-'+i,kind:'pickup',number:1,place:'Fixture Shipping',address:load.pickup_address,
    zone:'America/Chicago',at:load.pickup_at,arrivedAt:at(-150),doneAt:at(-120),pods:[],
    bolFiles:[{id:docs[i].id,name:docs[i].file_name,original:true,attachedAt:at(-120)}]},
  {key:'delivery-'+i,kind:'delivery',number:1,place:'Fixture Distribution and Receiving',address:load.delivery_address,
    zone:'America/Chicago',at:load.delivery_at,arrivedAt:null,doneAt:null,pods:[],bolFiles:[]},
]]));
const readOnly=new Set(['rr_company_my_offices','rr_company_office_operators','rr_company_pending_admin_invites',
  'rr_lease_open_driver_workspace','rr_lease_driver_route','rr_lease_pod_invoice_drafts','rr_company_billing_status',
  'rr_company_invoice_request_status','rr_lease_step3_worklist','rr_lease_step3_company_summary',
  'rr_lease_step3_firstline_proofs','rr_driver_notices','rr_driver_open_terminal_loads','rr_driver_detention_stops',
  'rr_lease_pod_correction_loads','rr_driver_stop_mail_receipts','rr_lease_step3_pod_status','rr_lease_driver_weekly_cost_rates']);
function matches(filter,value){
  if(!filter)return true;
  if(filter.startsWith('eq.'))return filter.slice(3)===String(value);
  if(filter.startsWith('neq.'))return filter.slice(4)!==String(value);
  if(filter.startsWith('in.('))return filter.slice(4,-1).split(',').includes(String(value));
  throw Error('Unsupported fixture filter '+filter);
}
const androidUserAgent='Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined,
  args:process.env.TEST_CHROMIUM_ARGS?JSON.parse(process.env.TEST_CHROMIUM_ARGS):[]});

async function run(viewport){
  let opened=false;
  const writes=[];
  const androidBrowser={newContext:options=>browser.newContext({...options,userAgent:androidUserAgent,deviceScaleFactor:2})};
  const fixture=await visit(androidBrowser,viewport,{profile:'carrier',intercept:async({req,url,route})=>{
    if(req.method()==='OPTIONS')return false;
    const name=url.pathname.split('/').pop(),q=url.searchParams;
    const reply=async(json,headers={})=>{await route.fulfill({json,headers});return true;};
    if(!['GET','HEAD'].includes(req.method())&&!readOnly.has(name)){
      writes.push(req.method()+' '+url.pathname);await route.abort();return true;
    }
    if(!opened)return false;
    if(name==='rr_company_my_offices')return reply([{owner_id:owner,role:'admin'}]);
    if(name==='rr_company_office_operators')return reply(operators);
    if(['rr_company_pending_admin_invites','rr_company_billing_status','rr_lease_pod_invoice_drafts'].includes(name))return reply([]);
    if(name==='rr_lease_loads'){
      const selected=loads.filter(load=>['operator_id','id','status','load_type'].every(key=>matches(q.get(key),load[key])));
      return reply(req.headers().accept?.includes('vnd.pgrst.object')?selected[0]||null:selected,
        {'access-control-expose-headers':'Content-Range','content-range':selected.length?'0-'+(selected.length-1)+'/'+selected.length:'*/0'});
    }
    if(name==='rr_lease_driver_route')return reply(routes.get(req.postDataJSON().p_load_id)||[]);
    if(name==='rr_lease_documents')return reply(docs.filter(doc=>['load_id','kind','id','is_current','is_ready'].every(key=>matches(q.get(key),doc[key]))));
    if(name==='rr_lease_freight_payments'){
      assert.equal(req.method(),'GET');
      assert.equal(q.get('operator_id'),'in.('+operators.map(o=>o.id).join(',')+')');
      assert.equal(q.get('select'),'operator_id,week_start,paid_at,payment_amount_cents');
      assert.equal(q.get('limit'),'100');
      return reply([]);
    }
    if(name==='rr_lease_settlements')return reply([{id:id(301),operator_id:operators[0].id,driver_name:operators[0].driver_name,
      week_start:'2026-11-30',status:'draft'}]);
    if(name==='rr_lease_step3_worklist')return reply({settlements:[]});
    if(name==='rr_company_invoice_request_status')return reply('ineligible');
    return false;
  }});
  const {context,page}=fixture;
  const cdp=await context.newCDPSession(page);
  async function metrics(){return page.evaluate(()=>{
    const style=element=>({overflowX:getComputedStyle(element).overflowX,overflowY:getComputedStyle(element).overflowY,
      overscrollY:getComputedStyle(element).overscrollBehaviorY,clientHeight:element.clientHeight,scrollHeight:element.scrollHeight});
    return {scrollY,viewport:innerHeight,html:style(document.documentElement),body:style(document.body),
      standalone:matchMedia('(display-mode: standalone)').matches,scrollingElement:document.scrollingElement.tagName};
  });}
  async function swipe(up=true){
    const x=Math.round(viewport.width*.6),start=up?viewport.height-110:150,end=up?160:viewport.height-110;
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x,y:start}]});
    for(let step=1;step<=12;step++){
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:1,x,y:start+(end-start)*step/12}]});
      await new Promise(resolve=>setTimeout(resolve,18));
    }
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    // A tap during Chromium's inertial fling cancels motion instead of
    // activating the row. Measure and tap only after the viewport settles.
    await page.evaluate(async()=>{
      let y=scrollY,stableSince=performance.now();
      const deadline=stableSince+2500;
      while(performance.now()<deadline){
        await new Promise(resolve=>requestAnimationFrame(resolve));
        if(scrollY!==y){y=scrollY;stableSince=performance.now();}
        if(performance.now()-stableSince>=140)return;
      }
      throw Error('Touch scroll did not settle.');
    });
  }
  async function screenshot(label){
    if(!output)return;
    await mkdir(output,{recursive:true});
    await page.screenshot({path:join(output,'android-'+viewport.width+'-'+label+'.png')});
  }
  try{
    await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'display-mode',value:'standalone'}]});
    opened=true;
    await page.goto(origin+'/operator?company=1',{waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'MyLoad · Inbox',exact:true}).waitFor();
    await page.getByTestId('today-driver').nth(2).waitFor();
    await page.waitForLoadState('networkidle');
    const before=await metrics();
    assert.ok(before.html.scrollHeight>viewport.height+100,'The test list must extend below the phone.');
    await screenshot('inbox-before');
    await swipe();
    const after=await metrics();
    console.log(JSON.stringify({width:viewport.width,before,after}));
    await screenshot('inbox-after');
    assert.ok(after.scrollY>before.scrollY+50,'A real upward finger swipe must scroll the Android company inbox.');
    for(let tries=0;tries<5;tries++){
      const bounds=await page.getByRole('button',{name:'Office tools',exact:true}).boundingBox();
      if(bounds&&bounds.y>=0&&bounds.y+bounds.height<=viewport.height)break;
      await swipe();
    }
    const tools=page.getByRole('button',{name:'Office tools',exact:true});
    const bounds=await tools.boundingBox();
    assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=viewport.height,'Office tools must be reachable by touch scrolling.');
    // Tap an already visible control: Playwright must not supply scrolling for us.
    await page.touchscreen.tap(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    await page.locator('summary').filter({hasText:'Documents & dispatch'}).waitFor();
    await screenshot('office-tools');
    await page.getByRole('button',{name:'‹ Drivers & loads',exact:true}).tap();
    await page.getByTestId('today-driver').nth(2).waitFor();
    await page.evaluate(()=>window.scrollTo(0,0));
    const initial=await metrics();
    await swipe();
    assert.ok((await metrics()).scrollY>initial.scrollY+50,'Returning to the inbox keeps native scrolling.');
    const driver=page.getByTestId('today-driver').nth(2);
    const driverBounds=await driver.boundingBox();
    assert.ok(driverBounds&&driverBounds.y>=0&&driverBounds.y+driverBounds.height<=viewport.height,'The last driver is reachable by finger scrolling.');
    await page.touchscreen.tap(driverBounds.x+driverBounds.width/2,driverBounds.y+driverBounds.height/2);
    await page.getByRole('navigation',{name:'Company overview navigation'}).waitFor();
    await page.getByRole('button',{name:'Back to overview',exact:true}).tap();
    await page.getByTestId('today-driver').nth(2).waitFor();
    await screenshot('returned-inbox');
    assert.deepEqual(writes,[],'The scrolling test performs no writes.');
    fixture.check();
    console.log('PASS — Android '+viewport.width+'px native touch scroll, lower controls and inbox return.');
  }finally{await context.close();}
}
try{
  await run({width:360,height:740});
  await run({width:412,height:892});
}finally{await browser.close();}
