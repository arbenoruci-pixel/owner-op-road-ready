// Only a local build is permitted. visit() supplies a synthetic session and
// blocks third-party traffic. The invoice function is simulated in this file.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {visit} from './browser-arrival-email.mjs';
import {portalProject} from '../../lib/rr-lease/portal-project.js';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=new URL(process.env.TEST_OPERATOR_ORIGIN||'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const screenshots=process.env.COMPANY_SCREENSHOTS;
const endpoint=portalProject+'/functions/v1/rr-invoice-request';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const principal=id(11);
const current=Date.now(),now=current-((current-16*3600_000)%86400_000);
const when=minutes=>new Date(now+minutes*60000).toISOString();
const zone='America/Chicago';
const future=id(501),active=id(502),completed=id(503),proof=id(601);
const cities=['Chicago, IL 60601','Indianapolis, IN 46201','Madison, WI 53703','Rockford, IL 61101'];
const places=['Lakeside Distribution','Gateway Market','Capitol Foods','River Warehouse'];
const address=i=>(110+i)+' Main Street, '+cities[i];

function fleet(admin,invoiced){
  const owner=admin?id(201):principal;
  const carrier={id:id(12),carrier_user_id:owner,workspace_kind:'carrier',company_name:'Blue Ridge Express',driver_name:'Casey Lee'};
  const driver={id:id(13),carrier_user_id:owner,workspace_kind:'leased',driver_user_id:id(91),company_name:'Prairie Logistics',driver_name:'Sam Rivers'};
  const other={...driver,id:id(14),carrier_user_id:id(202),driver_name:'Other fleet'};
  function load(key,number,broker,status,from,to,start,end,gross){
    return {id:key,operator_id:driver.id,load_number:number,broker_name:broker,status,load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',
      pickup_address:address(from),delivery_address:address(to),pickup_at:when(start),delivery_at:when(end),
      pickup_timezone:zone,delivery_timezone:zone,updated_at:when(-35),gross_cents:gross*100,steps:[],
      broker_rules:{tripMileage:{loaded:205,empty:14,stops:[address(from),address(to)]}},
      actual_delivery_date:null,final_pod_id:null,pod_received_at:key===completed?when(-1450):null};
  }
  const loads=[
    load(future,'8142','Beacon Freight','assigned',1,2,1440,1820,1380),
    load(active,'7826','Horizon Logistics','picked_up',0,1,-100,145,1150),
    // The dispatch row is stale. The one-drop route and signed POD show physical completion.
    load(completed,'7314','Lakeview Freight','assigned',3,0,-1750,-1460,925),
  ];
  const routes=new Map(loads.map(row=>[row.id,[
    {kind:'pickup',number:1,key:'p-'+row.load_number,address:row.pickup_address,place:places[cities.findIndex(c=>row.pickup_address.endsWith(c))],
      zone,at:row.pickup_at,doneAt:row.id===future?null:row.pickup_at,arrivedAt:null,reference:'PU-'+row.load_number,pods:[],
      bolFiles:row.id===future?[]:[{id:row.id===active?id(602):id(603)}]},
    {kind:'delivery',number:1,key:'d-'+row.load_number,address:row.delivery_address,place:places[cities.findIndex(c=>row.delivery_address.endsWith(c))],
      zone,at:row.delivery_at,doneAt:null,arrivedAt:null,reference:'DL-'+row.load_number,bolFiles:[],
      pods:row.id===completed?[{id:proof,name:'signed.pdf',attachedAt:row.pod_received_at,original:true,rejected:false}]:[]},
  ]]));
  const documents=[[proof,completed,'pod'],[id(602),active,'bol'],[id(603),completed,'bol'],[id(604),future,'ratecon']].map(([key,load_id,kind])=>({
    id:key,load_id,kind,file_name:kind+'.pdf',is_current:true,is_ready:true,operator_visible:true,mime_type:'application/pdf',
  }));
  const draft={load_id:completed,load_number:'7314',driver_name:driver.driver_name,broker_name:loads[2].broker_name,gross_cents:loads[2].gross_cents,
    blocking_reasons:[],draft_id:'D-7314',status:invoiced?'factoring_recorded':'ready',invoice_number:invoiced?'INV-7314':null,
    deliveries:{total:1,covered:[{delivery:1,document_id:proof}]},
    notifications:[{document_id:proof,file_name:'signed.pdf',status:'accepted',review_status:'APPROVED',verified_for_billing:true}]};
  return {owner,carrier,driver,other,loads,routes,documents,draft};
}

function matches(filter,value){
  if(!filter)return true;
  if(filter.startsWith('eq.'))return filter.slice(3)===String(value);
  if(filter.startsWith('neq.'))return filter.slice(4)!==String(value);
  if(filter.startsWith('in.('))return filter.slice(4,-1).split(',').includes(String(value));
  throw Error('Unsupported fixture filter '+filter);
}
const readOnly=new Set(['rr_company_my_offices','rr_company_office_operators','rr_company_pending_admin_invites','rr_lease_open_driver_workspace',
  'rr_company_invoice_request_status','rr_company_billing_status',
  'rr_lease_driver_route','rr_lease_pod_invoice_drafts','rr_driver_notices','rr_lease_step3_pod_status','rr_driver_open_terminal_loads',
  'rr_driver_stop_mail_receipts','rr_lease_pod_correction_loads','rr_driver_detention_stops']);

async function scenario(browser,mode,width){
  const admin=mode==='admin',invoiced=mode==='invoiced',offline=mode==='offline';
  const {owner,carrier,driver,other,loads,routes,documents,draft}=fleet(admin,invoiced);
  const submitted=[],unexpected=[],checked=[];
  let opened=false,allowRequest=false,accepted=false;
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  const sending=Promise.withResolvers();
  const fixture=await visit(browser,{width,height:width<375?680:844},{profile:'carrier',intercept:async({req,url,route})=>{
    if(req.method()==='OPTIONS')return false;
    const name=url.pathname.split('/').pop(),params=url.searchParams;
    async function reply(json,headers={}){await route.fulfill({json,headers});return true;}
    if(url.href===endpoint){
      assert.ok(allowRequest,'No invoice request before the explicit tap.');
      assert.equal(req.method(),'POST');
      assert.match(req.headers().authorization||'',/^Bearer /);
      const payload=JSON.parse(Buffer.from(req.headers().authorization.split('.')[1],'base64url'));
      assert.equal(payload.sub,principal);
      assert.deepEqual(req.postDataJSON(),{loadId:completed});
      submitted.push(req.postDataJSON().loadId);
      assert.equal(submitted.length,1,'Repeated taps cannot post a second request.');
      sending.resolve();
      await hold;
      if(offline){await route.abort('internetdisconnected');return true;}
      accepted=true;
      return reply({status:'accepted'});
    }
    if(!['HEAD','GET'].includes(req.method())&&!readOnly.has(name)){
      unexpected.push(req.method()+' '+url.pathname);await route.abort();return true;
    }
    if(name==='rr_lease_open_driver_workspace')return reply(admin&&!opened?[{...carrier,carrier_user_id:principal}]:[carrier,driver]);
    if(name==='rr_company_my_offices')return reply([{role:admin?'admin':'owner',owner_id:owner}]);
    if(name==='rr_company_pending_admin_invites')return reply([]);
    if(name==='rr_company_office_operators')return reply([carrier,driver,other]);
    if(!opened)return false;
    if(name==='rr_lease_loads'){
      const scope=params.get('operator_id');
      assert.ok(scope&&!scope.includes(other.id));
      const rows=loads.filter(l=>['operator_id','id','status','load_type'].every(k=>matches(params.get(k),l[k])));
      return reply(req.headers().accept?.includes('vnd.pgrst.object')?rows[0]||null:rows,
        {'access-control-expose-headers':'Content-Range','content-range':rows.length?'0-'+(rows.length-1)+'/'+rows.length:'*/0'});
    }
    if(name==='rr_lease_settlements')return reply([]);
    if(name==='rr_company_billing_status'){
      const ids=req.postDataJSON().p_load_ids;
      return reply(!invoiced&&ids.includes(completed)?[{load_id:completed,status:'none',revision:0,can_edit:true}]:[]);
    }
    if(name==='rr_company_invoice_request_status'){
      const {p_load_id:key}=req.postDataJSON();
      assert.deepEqual(req.postDataJSON(),{p_load_id:key});
      assert.ok(routes.has(key));
      checked.push(key);
      return reply(key!==completed?'ineligible':invoiced?'invoiced':accepted?'accepted':'eligible');
    }
    if(name==='rr_lease_driver_route'){
      const loadId=req.postDataJSON().p_load_id;
      assert.ok(routes.has(loadId));return reply(routes.get(loadId));
    }
    if(name==='rr_lease_documents')return reply(documents.filter(d=>['load_id','kind','id','is_current','is_ready'].every(k=>matches(params.get(k),d[k]))));
    if(name==='rr_lease_pod_invoice_drafts'){
      const key=req.postDataJSON().p_load_id;
      return reply(!key||key===completed?[draft]:[]);
    }
    return false;
  }});
  const {page}=fixture;
  const button=name=>page.getByRole('button',{name});
  const request=button(/^Request invoice$/i);
  const progress=page.getByRole('region',{name:'Trip progress'});
  const loadRow=number=>button(new RegExp('Load #'+number+'\\b','i'));
  async function snapshot(label){
    await page.waitForLoadState('networkidle');
    const [visible,scroll]=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);
    assert.ok(scroll<=visible+1,'No horizontal overflow at '+width+'px on '+label);
    if(!screenshots)return;
    await mkdir(screenshots,{recursive:true});
    await page.screenshot({path:join(screenshots,'trip-'+mode+'-'+width+'-'+label+'.png')});
  }
  async function openTrip(number){
    await loadRow(number).click();
    await page.getByText('Trip progress',{exact:true}).first().waitFor();
    await page.waitForLoadState('networkidle');
    assert.match(await page.locator('body').innerText(),new RegExp(number));
  }
  async function unavailable(){
    if(await request.count())assert.equal(await request.isEnabled(),false);
    assert.deepEqual(submitted,[]);
  }
  try{
    await page.clock.setFixedTime(new Date(now));
    opened=true;
    if(admin)await page.goto(origin+'/operator?company=1',{waitUntil:'domcontentloaded'});
    else{
      await page.getByLabel('Profile',{exact:true}).click();
      await button(/^Company control$/i).click();
    }
    const drivers=page.getByTestId('today-driver');
    await drivers.filter({hasText:driver.driver_name}).waitFor();
    assert.equal(await drivers.filter({hasText:other.driver_name}).count(),0);
    await drivers.filter({hasText:driver.driver_name}).click();
    await loadRow('7314').waitFor();
    await snapshot('list');
    assert.equal(await button(/Load #(8142|7826|7314)/).count(),3);
    assert.match(await loadRow('8142').innerText(),/Up next/i);
    assert.match(await loadRow('7826').innerText(),/\bActive\b/i);
    assert.match(await loadRow('7314').innerText(),/Completed/i);
    if(invoiced)assert.match(await loadRow('7314').innerText(),/Invoiced[\s\S]*INV-7314/i);
    const activeMark=loadRow('7826').locator('[aria-hidden="true"][data-status="active"]');
    await activeMark.waitFor();
    const green=await activeMark.evaluate(el=>{
      const css=getComputedStyle(el);
      return [css.backgroundColor,css.color,css.borderColor].some(color=>{
        const [r,g,b,a=1]=(color.match(/[.\d]+/g)||[]).map(Number);
        return a>0&&g>r&&g>b;
      });
    });
    assert.ok(green,'Active trip has a green marker.');
    assert.equal(await page.locator('[aria-hidden="true"][data-status="active"]').count(),1);
    assert.deepEqual(submitted,[]);
    if(mode==='owner'||admin){
      await openTrip('8142');await unavailable();
      assert.equal(await progress.locator('li[data-step="pending"]').count(),2);
      await button(/All loads/i).click();
      await openTrip('7826');await unavailable();await snapshot('active');
      assert.match(await progress.locator('li[data-step="current"]').innerText(),/Delivery 1/);
      await button(/All loads/i).click();
    }
    await openTrip('7314');
    await snapshot('completed');
    assert.equal(await progress.locator('li[data-step="done"]').count(),2);
    assert.match(await progress.innerText(),/POD received/i);
    if(invoiced){
      await unavailable();
      assert.match(await progress.innerText(),/Invoiced .*INV-7314/i);
    }
    else{
      await progress.getByRole('button',{name:'Generate invoice',exact:true}).waitFor();
      await progress.getByText('Email the office',{exact:true}).click();
      await request.waitFor();
      await progress.getByRole('link',{name:'Download draft PDF'}).waitFor();
      assert.match(await progress.innerText(),/1\/1 deliveries verified/);
      if(mode==='owner'){
        await button(/^View draft invoice$/).tap();
        const pdf=page.getByRole('dialog',{name:'Freight invoice draft'});
        await pdf.getByRole('img',{name:'Page 1 of 1'}).waitFor();
        await pdf.getByRole('button',{name:'Close',exact:true}).tap();
      }
      assert.equal(await request.isEnabled(),true);
      assert.deepEqual(submitted,[]);
      assert.ok(checked.includes(completed),'Check eligibility before sending.');
      allowRequest=true;
      const sent=page.waitForRequest(r=>r.url()===endpoint&&r.method()==='POST');
      await request.scrollIntoViewIfNeeded();
      const bounds=await request.boundingBox();
      await request.tap();
      await sent;
      await sending.promise;
      assert.deepEqual(submitted,[completed]);
      assert.equal(await button(/^Requesting/i).isDisabled(),true);
      // While the provider has not yet answered, simulate a second finger tap.
      await page.touchscreen.tap(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
      release();
      if(offline){
        await page.getByText(/Could not confirm/i).first().waitFor();
        assert.doesNotMatch(await page.locator('body').innerText(),/Invoice requested/i);
      }else await page.getByText('Invoice requested',{exact:true}).first().waitFor();
      await snapshot(offline?'offline':'requested');
      assert.deepEqual(submitted,[completed]);
      allowRequest=false;
      if(offline){
        const before=checked.length;
        await button(/^Check status$/i).click();
        await page.waitForLoadState('networkidle');
        if(!await request.isVisible())await progress.getByText('Email the office',{exact:true}).click();
        await request.waitFor();
        assert.ok(checked.slice(before).includes(completed));
        assert.deepEqual(submitted,[completed],'A status check cannot resend an uncertain request.');
      }else{
        const before=checked.length;
        await page.goto(origin+'/operator?company=1&invoiceLoad='+completed,{waitUntil:'domcontentloaded'});
        await page.getByText('Trip progress',{exact:true}).first().waitFor();
        await page.getByText('Invoice requested',{exact:true}).first().waitFor();
        await snapshot('linked');
        assert.match(await page.locator('body').innerText(),/7314/);
        assert.ok(checked.slice(before).includes(completed),'Reopening a link checks the stored status.');
        assert.deepEqual(submitted,[completed],'A direct link cannot resend an invoice request.');
        if(await request.count())assert.equal(await request.isEnabled(),false);
        if(admin){
          await page.goto(origin+'/operator?company=1&invoiceLoad='+id(999),{waitUntil:'domcontentloaded'});
          await page.getByText(/This load is unavailable in the current company/i).waitFor();
          assert.equal(await progress.count(),0);
          assert.equal(await request.count(),0);
          assert.deepEqual(submitted,[completed]);
        }
      }
    }
    assert.deepEqual(unexpected,[]);
    fixture.check();
    console.log('Passed trip status and invoice guard',mode,width+'px');
  }catch(e){
    console.error(await page.locator('body').innerText(),{mode,submitted,unexpected});
    throw e;
  }finally{release();await fixture.context.close();}
}
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  for(const [mode,width] of [['owner',390],['admin',320],['invoiced',390],['offline',390]])await scenario(browser,mode,width);
}finally{await browser.close();}
