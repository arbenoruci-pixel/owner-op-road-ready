// Run against a local production build with TEST_OPERATOR_ORIGIN set to localhost.
// visit() intercepts all remote calls, blocks workers, and seeds a synthetic account.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const output=process.env.COMPANY_SCREENSHOTS;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id(11);
const operators=['Alex Miller','Maya Flores','Owen Reed'].map((name,i)=>({
  id:id(i?20+i:12),workspace_kind:i?'leased':'carrier',carrier_user_id:owner,driver_user_id:i?id(70+i):null,
  driver_name:name,company_name:['Blue Ridge Express','Willow Logistics','Lakeview Trucking'][i],
}));
// A consistent morning, including when this test runs near midnight. Keep it
// before the synthetic session’s expiry without advancing the browser clock.
const instant=Date.now();
const now=instant-((instant-16*3600_000)%86400_000);
const iso=minutes=>new Date(now+minutes*60000).toISOString();
const zone='America/Chicago';
const priorMonday=iso(-1440*(7+(new Date(now).getUTCDay()+6)%7)).slice(0,10);
const settlement={id:id(301),operator_id:operators[2].id,driver_name:operators[2].driver_name,week_start:priorMonday,status:'draft'};
const week={...settlement,settlement_id:settlement.id,company_name:operators[2].company_name,
  eligible:true,revision:1,source_hash:'a'.repeat(64),saved_hash:'a'.repeat(64),schedules:[],extras:[],receipts:[],ledger:[],
  loads:[{id:id(302),operator_id:settlement.operator_id,load_number:'6103',broker_name:'Midwest Freight',load_type:'FREIGHT',
    status:'closed',billing_channel:'FIRSTLINE_FACTORED',ledger_mode:'ITEMIZED',billing_status:'invoiced',pod_complete:true,
    gross_cents:100000,share_bps:9200,all_stops_done:true,actual_delivery_date:priorMonday,delivery_date:priorMonday}]};
const cities=['Chicago, IL 60601','Madison, WI 53703','Rockford, IL 61101','Milwaukee, WI 53202','Joliet, IL 60431',
  'Kenosha, WI 53140','Indianapolis, IN 46201','Gary, IN 46402','Peoria, IL 61602','Toledo, OH 43601'];
const places=['Midwest Freight','Capitol Foods','Summit Packaging','Harbor Cold Storage','Prairie Distribution',
  'Great Lakes Foods','Monument Shipping','County Warehouse','River Storage','Western Receiving'];
const loads=[],routes=new Map(),docs=[],drafts=[];
function load(n,driver,number,status,locations,minutes,gross,miles){
  const stops=locations.map((city,i)=>{
    const done=(i===0&&status==='picked_up')||status==='delivered';
    return {kind:i?'delivery':'pickup',number:i||1,key:'stop-'+n+'-'+i,place:places[city],address:(101+city)+' Main St, '+cities[city],
      zone,at:iso(minutes[i]),doneAt:done?iso(minutes[i]+5):null,arrivedAt:done?iso(minutes[i]-5):null,
      reference:'REF-'+n+i,pods:[],bolFiles:[]};
  });
  const row={id:id(n),operator_id:operators[driver].id,load_type:'FREIGHT',load_number:String(number),
    broker_name:['Beacon Logistics','Lakeview Freight','Midwest Freight'][driver],status,billing_channel:'FIRSTLINE_FACTORED',
    pickup_at:stops[0].at,delivery_at:stops.at(-1).at,pickup_timezone:zone,delivery_timezone:zone,
    pickup_address:stops[0].address,delivery_address:stops.at(-1).address,
    broker_rules:{tripMileage:{loaded:miles,empty:12,stops:stops.map(s=>s.address)}},gross_cents:gross*100,
    steps:[],updated_at:iso(-8),actual_delivery_date:status==='delivered'?stops.at(-1).doneAt.slice(0,10):null,
    pod_received_at:status==='delivered'?iso(minutes.at(-1)+15):null,final_pod_id:null};
  loads.push(row);
  routes.set(row.id,stops);
  return row;
}
function file(row,kind,n,stop){
  const doc={id:id(n),kind,is_current:true,is_ready:true,load_id:row.id,file_name:kind+'-'+stop+'-'+n+'.pdf',
    mime_type:'application/pdf',operator_visible:true,created_at:iso(-25)};
  docs.push(doc);
  routes.get(row.id)[stop][kind==='pod'?'pods':'bolFiles'].push({id:doc.id,name:doc.file_name,attachedAt:iso(-25),original:true,rejected:false});
  return doc.id;
}
function draft(row,status,verified,invoice_number=null){
  drafts.push({load_id:row.id,load_number:row.load_number,driver_name:operators.find(o=>o.id===row.operator_id).driver_name,
    broker_name:row.broker_name,draft_id:'DRAFT-'+row.load_number,gross_cents:row.gross_cents,
    pickup_address:row.pickup_address,delivery_address:row.delivery_address,status,invoice_number,
    deliveries:{total:routes.get(row.id).length-1,covered:verified.map((document_id,i)=>({delivery:i+1,document_id}))},
    notifications:docs.filter(d=>d.load_id===row.id&&d.kind==='pod').map(d=>({
      document_id:d.id,status:'accepted',file_name:d.file_name,review_status:'APPROVED',verified_for_billing:true,
    }))});
}
load(101,0,4208,'assigned',[0,1],[35,300],740,157);
const multi=load(102,1,7041,'delivered',[2,3,5,1],[-830,-450,-300,-110],1975,345);
file(multi,'bol',201,0);
const first=file(multi,'pod',202,1);
file(multi,'pod',203,1); // Another file belongs to delivery one, leaving delivery three open.
const second=file(multi,'pod',204,2);
draft(multi,'pending_review',[first,second]);
load(103,2,7302,'picked_up',[4,6],[-120,130],1120,218);
const ready=load(104,2,6570,'delivered',[8,4],[-1950,-1660],960,132);
file(ready,'bol',205,0);
ready.final_pod_id=file(ready,'pod',206,1);
draft(ready,'ready',[ready.final_pod_id]);
load(105,0,7700,'assigned',[1,9],[1420,2110],1780,421);
const billed=load(106,1,6897,'delivered',[7,4],[-3400,-3150],800,99);
billed.final_pod_id=file(billed,'pod',207,1);
draft(billed,'factoring_recorded',[billed.final_pod_id],'INV-6897');

function matches(filter,value){
  if(!filter)return true;
  if(filter.startsWith('eq.'))return filter.slice(3)===String(value);
  if(filter.startsWith('neq.'))return filter.slice(4)!==String(value);
  if(filter.startsWith('in.('))return filter.slice(4,-1).split(',').includes(String(value));
  throw new Error('Unsupported fixture filter '+filter);
}
const readOnly=new Set(['rr_company_freight_week','rr_lease_open_driver_workspace','rr_lease_driver_route','rr_lease_pod_invoice_drafts','rr_lease_step3_worklist',
  'rr_company_broker_watch_status','rr_company_health_status','rr_company_ai_control_status','rr_company_broker_mail_routes',
  'rr_pickup_mail_status','rr_pickup_attachments','rr_lease_week_load_preview','rr_company_week_delivery',
  'rr_company_invoice_request_status','rr_company_billing_status',
  'rr_lease_step3_firstline_proofs','rr_lease_step3_company_summary','rr_driver_notices','rr_company_my_offices',
  'rr_company_office_operators','rr_company_pending_admin_invites','rr_driver_stop_mail_receipts','rr_lease_step3_pod_status',
  'rr_driver_open_terminal_loads','rr_lease_pod_correction_loads','rr_driver_detention_stops']);
async function run(browser,width,mode){
  let opened=false;
  const admin=mode==='admin',empty=mode==='empty',failure=mode==='failure';
  // visit() signs in as user 11. A delegated admin works in a different owner's office.
  const officeOwner=admin?id(91):owner;
  const officeOperators=operators.map(o=>({...o,carrier_user_id:officeOwner}));
  const writes=[],focused=[];
  const session=await visit(browser,{width,height:width<375?680:844},{profile:'carrier',intercept:async({url,req,route})=>{
    if(req.method()==='OPTIONS')return false;
    const name=url.pathname.split('/').pop(),params=url.searchParams;
    async function reply(json,headers={}){await route.fulfill({json,headers});return true;}
    if(!['GET','HEAD'].includes(req.method())&&!(req.method()==='POST'&&url.pathname.startsWith('/rest/v1/rpc/')&&readOnly.has(name))){
      writes.push(req.method()+' '+name);
      await route.abort();return true;
    }
    if(name==='rr_lease_open_driver_workspace'&&!admin)return reply(operators);
    if(name==='rr_company_office_operators')return reply([...officeOperators,
      {...operators[1],id:id(890),carrier_user_id:id(899),driver_name:'Foreign driver'}]);
    if(name==='rr_company_pending_admin_invites')return reply([]);
    if(name==='rr_company_broker_watch_status'||name==='rr_company_ai_control_status')return reply({owner:false,enabled:false});
    if(name==='rr_company_health_status')return reply({issues:[],openCount:0,verifiedRecoveries:0,lastScan:null});
    if(name==='rr_company_broker_mail_routes')return reply({watchEnabled:false,brokerEmail:null,settings:{},stale:false});
    if(name==='rr_pickup_mail_status')return reply({status:'none'});
    if(name==='rr_pickup_attachments')return reply([]);
    if(name==='rr_company_my_offices')return reply([{role:admin?'admin':'owner',owner_id:officeOwner}]);
    if(!opened)return false;
    if(name==='rr_lease_loads'){
      if(failure&&params.get('operator_id')?.startsWith('in.')){
        await route.fulfill({status:503,json:{message:'Synthetic read interruption'}});return true;
      }
      assert.ok(params.get('operator_id')&&!params.get('operator_id').includes(id(890)),'loads stay within the approved company');
      const rows=empty?[]:loads.filter(l=>['operator_id','id','status','load_type'].every(k=>matches(params.get(k),l[k])));
      return reply(req.headers().accept?.includes('vnd.pgrst.object')?rows[0]||null:rows,
        {'access-control-expose-headers':'Content-Range','content-range':rows.length?'0-'+(rows.length-1)+'/'+rows.length:'*/0'});
    }
    if(name==='rr_lease_driver_route'){
      const key=req.postDataJSON().p_load_id;
      assert.ok(routes.has(key));
      return reply(routes.get(key));
    }
    if(name==='rr_company_billing_status')return reply([]);
    if(name==='rr_company_invoice_request_status'){
      const key=req.postDataJSON().p_load_id;
      assert.deepEqual(req.postDataJSON(),{p_load_id:key});
      assert.ok(routes.has(key));
      return reply(key===billed.id?'invoiced':key===ready.id?'eligible':'ineligible');
    }
    if(name==='rr_lease_documents'){
      return reply(empty?[]:docs.filter(d=>['load_id','kind','id','is_current','is_ready'].every(k=>matches(params.get(k),d[k]))));
    }
    if(name==='rr_lease_pod_invoice_drafts'){
      const key=req.postDataJSON().p_load_id;
      if(key)focused.push(key);
      return reply(empty||failure?[]:drafts.filter(d=>!key||d.load_id===key));
    }
    if(name==='rr_lease_settlements'){
      assert.equal(req.method(),'GET');
      assert.equal(params.get('operator_id'),'in.('+officeOperators.map(o=>o.id).join(',')+')');
      assert.equal(params.get('select'),'id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents');
      assert.equal(params.get('status'),null);
      assert.equal(params.get('limit'),'100');
      return reply(empty||failure?[]:[settlement]);
    }
    if(name==='rr_lease_freight_payments'){
      assert.equal(req.method(),'GET');
      assert.equal(params.get('operator_id'),'in.('+officeOperators.map(o=>o.id).join(',')+')');
      assert.equal(params.get('select'),'operator_id,week_start,paid_at,payment_amount_cents');
      assert.equal(params.get('limit'),'100');
      return reply([]);
    }
    if(name==='rr_lease_settlement_totals'){
      assert.equal(params.get('settlement_id'),'eq.'+settlement.id);
      return reply([{...settlement,settlement_id:settlement.id,load_count:1,invoice_gross_cents:100000,
        fee_eligible_gross_cents:100000,lumper_reimbursement_cents:0,credit_cents:0,
        estimated_net_cents:92000,verified_net_cents:0,net_cents:null,negative_balance_cents:0}]);
    }
    if(['rr_company_freight_week','rr_lease_week_load_preview','rr_company_week_delivery'].includes(name)){
      assert.equal(admin,false);
      assert.deepEqual(req.postDataJSON(),{p_operator_id:settlement.operator_id,p_week:priorMonday});
      if(name==='rr_lease_week_load_preview')return reply([]);
      if(name==='rr_company_week_delivery')return reply({...week,email:'owen@example.test',driver_id:operators[2].driver_user_id,status:'ready'});
      return reply(week);
    }
    if(name==='rr_lease_step3_worklist')return reply({settlements:[settlement]});
    return false;
  }});
  const {page}=session;
  const issues=page.getByTestId('today-issue'),drivers=page.getByTestId('today-driver');
  const button=name=>page.getByRole('button',{name});
  const help=page.getByRole('complementary',{name:'About this alert'});
  async function checkHelp(title,instruction){
    await help.waitFor();
    const text=await help.innerText();
    assert.match(text,title);
    assert.match(text,instruction);
  }
  const snapshot=async label=>{
    await page.waitForLoadState('networkidle');
    const [client,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=client+1,'Horizontal overflow on '+label+' at '+width+'px');
    if(output){
      await mkdir(output,{recursive:true});
      await page.screenshot({path:join(output,mode+'-'+width+'-'+label+'-phone.png')});
      await page.screenshot({path:join(output,mode+'-'+width+'-'+label+'.png'),fullPage:true});
    }
  };
  try{
    await page.clock.setFixedTime(new Date(now));
    opened=true;
    if(admin)await page.goto(origin+'/operator?company=1',{waitUntil:'domcontentloaded'});
    else{
      await page.getByLabel('Profile',{exact:true}).click();
      await button(/^Company control$/i).click();
    }
    await page.getByRole('heading',{name:/MyLoad · Inbox/i}).waitFor();
    await page.getByRole('heading',{name:/Needs attention/i}).waitFor();
    await page.getByRole('heading',{name:/My drivers/i}).waitFor();
    await drivers.nth(2).waitFor();
    if(!empty&&!failure)await issues.filter({hasText:/Missing POD/i}).waitFor();
    await snapshot('overview');
    assert.equal(await drivers.count(),3);
    assert.equal(await page.getByText('Foreign driver',{exact:true}).count(),0);
    if(empty||failure){
      assert.equal(await issues.count(),0);
      if(failure){
        await page.getByText('Some checks are incomplete',{exact:true}).click();
        await page.getByText(/Some load details could not be checked/i).waitFor();
      }else await page.getByText(/No open alerts/i).waitFor();
    }else{
      const pod=issues.filter({hasText:/Missing POD/i});
      assert.equal(await pod.count(),1);
      const text=await pod.innerText();
      assert.match(text,/2\s*\/\s*3/);
      assert.match(text,/Delivery 3|Stop 3/i);
      assert.match(text,/7041/);
      assert.match(text,/3 files/i);
      assert.equal(await issues.count(),2);
      await button(/^See all 5$/i).click();
      assert.equal(await issues.count(),5);
      await snapshot('expanded');
      assert.equal(await issues.filter({hasText:/6897/}).count(),0);
      assert.equal(await issues.filter({hasText:/Ready to invoice/i}).count(),1);
      assert.equal(await issues.filter({hasText:/Missing BOL/i}).count(),1);
      assert.equal(await issues.filter({hasText:/Pickup in \d+/i}).count(),1);
      assert.equal(await issues.filter({hasText:/Review settlement/i}).count(),1);
      const search=page.getByRole('searchbox');
      await search.fill('Flores');
      assert.equal(await drivers.count(),1);
      assert.match(await drivers.innerText(),/Maya Flores/);
      assert.equal(await issues.count(),1);
      await search.fill('');
      await search.fill('#7700');
      assert.equal(await drivers.count(),1);
      assert.match(await drivers.innerText(),/Alex Miller/);
      await drivers.click();
      await page.locator('[data-company-target="load"]').waitFor();
      assert.match(await page.locator('body').innerText(),/7700/);
      assert.equal(await help.count(),0,'Opening a load from search should not show unrelated alert help');
      await button(/Back to overview/i).click();
      await drivers.first().waitFor();
      assert.equal(await search.inputValue(),'#7700');
      await search.fill('');
      await button(/^Active\b/i).click();
      assert.equal(await drivers.count(),2);
      assert.equal(await button(/^Invoiced\b/i).count(),0);
      await button(/^All drivers\b/i).click();
      assert.equal(await drivers.count(),3);
      const idle=drivers.filter({hasText:'Maya Flores'});
      const live=drivers.filter({hasText:'Alex Miller'});
      assert.match(await idle.innerText(),/No active load/i);
      assert.doesNotMatch(await idle.innerText(),/7041|6897/);
      assert.equal(await idle.getAttribute('data-active'),null);
      assert.match(await live.innerText(),/4208/);
      assert.doesNotMatch(await live.innerText(),/7700/);
      assert.equal(await drivers.filter({hasText:/Invoiced|Paid|INV-6897/i}).count(),0);
      assert.equal(await live.getAttribute('data-active'),'true');
      assert.ok(await live.getByText('Active',{exact:true}).evaluate(el=>{
        const [r,g,b]=getComputedStyle(el).color.match(/\d+/g).map(Number);
        return g>r&&g>b;
      }));
      await idle.click();
      await button(/Load #6897/).waitFor();
      assert.match(await button(/Load #6897/).innerText(),/Invoiced[\s\S]*INV-6897/i);
      assert.doesNotMatch(await button(/Load #7041/).innerText(),/Invoiced|Paid|INV-6897/i);
      await snapshot('invoiced');
      await button(/Back to overview/i).click();
      await drivers.first().waitFor();
      assert.equal(await button(/^All drivers\b/i).getAttribute('aria-pressed'),'true');
      await search.fill('INV-6897');
      await drivers.nth(1).waitFor({state:'detached'});
      assert.equal(await drivers.count(),1);
      assert.match(await idle.innerText(),/6897/);
      assert.doesNotMatch(await idle.innerText(),/Invoiced|Paid|INV-6897/i);
      await search.fill('');
      await pod.click();
      const target=page.locator('[data-company-target="stop"]');
      await target.waitFor();
      assert.match(await target.innerText(),/Delivery 3/i);
      assert.match(await target.innerText(),/Capitol Foods/);
      assert.match(await target.innerText(),/Missing POD/i);
      await checkHelp(/Missing POD · #7041/i,/signed POD.*other stops/i);
      assert.equal(await button(/^Review delivery coverage$/i).count(),1);
      await snapshot('delivery');
      await target.getByRole('button',{name:'Review delivery coverage'}).click();
      const review=page.getByRole('region',{name:'Freight invoice drafts'});
      await review.getByText(/7041/).first().waitFor();
      assert.deepEqual([...new Set(focused)],[multi.id]);
      assert.match(await review.innerText(),/2 of 3/);
      assert.doesNotMatch(await review.innerText(),/6897|6570/);
      await snapshot('coverage');
      await button(/^‹ Inbox$/i).click();
      await issues.filter({hasText:/Missing BOL/i}).click();
      await target.waitFor();
      assert.match(await target.innerText(),/Pickup 1/i);
      assert.match(await target.innerText(),/Missing BOL/i);
      await checkHelp(/Missing BOL · #7302/i,/bill of lading.*pickup files/i);
      assert.equal(await button(/^Review delivery coverage$/i).count(),0);
      await button(/Back to overview/i).click();
      await issues.filter({hasText:/Pickup in \d+/i}).click();
      await checkHelp(/Pickup in \d+.*#4208/i,/No arrival.*driver/i);
      await button(/Back to overview/i).click();
      await drivers.filter({hasText:/Owen Reed/i}).click();
      await button(/7302/).waitFor();
      assert.equal(await button(/7041/).count(),0);
      assert.equal(await page.getByText('No loads assigned.',{exact:true}).count(),0);
      await snapshot('driver');
      await button(/7302/).click();
      await page.locator('[data-company-target="load"]').waitFor();
      assert.match(await page.locator('body').innerText(),/7302/);
      await snapshot('load');
      await button(/Back to overview/i).click();
      await issues.filter({hasText:/Ready to invoice/i}).click();
      await review.getByText(/6570/).first().waitFor();
      await checkHelp(/Ready to invoice · #6570/i,/amount, recipient and documents/i);
      assert.deepEqual([...new Set(focused)],[multi.id,ready.id]);
      assert.doesNotMatch(await review.innerText(),/6897|7041/);
      await button(/^‹ Inbox$/i).click();
      await issues.filter({hasText:/Review settlement/i}).click();
      await checkHelp(/Review settlement · Owen Reed/i,/draft.*Mark as Paid/i);
      const statement=page.getByRole('region',{name:'Settlement review'});
      const weekly=statement.getByRole('region',{name:'Weekly settlement'});
      if(!admin){
        await weekly.getByRole('button',{name:'Paid',exact:true}).waitFor();
        assert.equal(await weekly.getByLabel('Choose a day in the settlement week').inputValue(),priorMonday);
        assert.match(await weekly.innerText(),/Lakeview Trucking/);
        await statement.getByText('Statement history & ledger',{exact:true}).click();
      }
      await statement.getByText('Owen Reed · '+priorMonday,{exact:true}).waitFor();
      await statement.getByText(/Estimated \$920\.00/).waitFor();
      if(admin)assert.equal(await weekly.count(),0);
      assert.doesNotMatch(await statement.innerText(),/Alex Miller|Maya Flores/);
      await snapshot('settlement');
    }
    session.check();
    assert.deepEqual(writes,[]);
    assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    console.log('Passed Company Control',mode,width,'px, scoped read-only data and mobile layout.');
  }catch(error){
    console.error(await page.locator('body').innerText(),{writes,focused});
    throw error;
  }finally{await session.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  for(const [width,mode] of [[390,'owner'],[320,'admin'],[390,'empty'],[390,'failure']])await run(browser,width,mode);
}finally{await browser.close();}
