// Exercise the installed driver's LOAD tab with a synthetic six-stop trip and a pending street.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {capturePodUploads,podUploadBytes} from './browser-arrival-email.mjs';

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const origin = new URL(process.env.TEST_OPERATOR_ORIGIN || 'http://127.0.0.1:3000').origin;
assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname),'The test browser requires a local app or public-assets proxy.');
const driverId = '00000000-0000-4000-8000-000000000101';
const companyId = '00000000-0000-4000-8000-000000000102';
const loadId = '00000000-0000-4000-8000-000000000103';
const brokerEmail = 'booking@example.test';
const documentId = '00000000-0000-4000-8000-000000000104';
const uploadId = '00000000-0000-4000-8000-000000000105';
const fixturePod = Buffer.from('%PDF-1.4\nSynthetic signed POD for delivery 2.\n%%EOF');
const pickupNote = 'Call shipper at 201-555-0140 at least 30 minutes before arrival for load readiness, the exact pickup address and dock door. No onsite waiting. Possible site: Example Metal, 230 Example Crescent, Cedar Grove, NJ 07009. Booking confirms Cedar Grove only. Pickup is nine pallets, 15,000 lb total, in a 53-foot van. Pickup reference pending.';
const deliveryNote = 'Call receiver at 507-555-0132 before delivery. Use the receiving entrance and bring the signed bill of lading. If the gate is closed, wait in the marked area and check the posted instructions. Deliver nine pallets and confirm the receiver signature before leaving.';

async function visit(browser, status, height=812, withQueue=false) {
  const context = await browser.newContext({viewport:{width:375,height},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  await capturePodUploads(context);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const owner = status === 'staging';
  const operator = {id:companyId,workspace_kind:owner ? 'carrier' : 'leased',carrier_user_id:owner ? driverId : null,
    driver_user_id:owner ? null : driverId,company_name:'Fixture carrier',driver_name:'Fixture driver'};
  const load = {id:loadId,operator_id:companyId,load_number:'SCREEN-6',broker_name:'Fixture Logistics',status,load_type:'FREIGHT',
    billing_channel:'FIRSTLINE_FACTORED',pickup_address:'Cedar Grove, NJ',delivery_address:'100 Final St, Winona, MN 55987',
    pickup_at:'2026-12-03T12:00:00Z',pickup_timezone:'America/New_York',broker_rules:{brokerEmail,brokerPhone:'312-555-0102'},steps:[]};
  const pickup = {key:'pickup-1',kind:'pickup',number:1,place:'Cedar Grove, NJ · confirm pickup street',address:load.pickup_address,
    reference:null,schedule:'Thu Dec 3 · 7:00–10:00 AM ET',note:pickupNote};
  const deliveries = Array.from({length:5},(_,index)=>({key:'delivery-'+(index+1),kind:'delivery',number:index+1,place:'Receiving '+(index+1),
    address:(100+index)+' Example St, Winona, MN 55987',schedule:'Fri Dec 4 · 8:00 AM CT',reference:'DR-'+(201+index),note:deliveryNote}));
  load.steps=[pickup,...deliveries].map(s=>({kind:s.kind,title:s.kind+' · '+s.place,address:s.address,place:s.place,detail:s.note}));
  const stops=[pickup,...deliveries].map(s=>({...s,
    key:createHash('md5').update(s.kind+':'+s.address.toLowerCase()).digest('hex')+'-1',
    arrivedAt:null,arrivalEnabled:true,arrivalTimeEnabled:true,doneAt:null,pods:[]}));

  const future={...load,id:'00000000-0000-4000-8000-000000000211',load_number:'NEXT-1',status:'assigned',
    pickup_address:'50 Sample St, Chicago, IL 60601',delivery_address:'100 Sample St, Detroit, MI 48226',pickup_at:'2099-01-02T16:00:00Z',steps:[]};
  const futureRoute=[{key:'future-pickup',kind:'pickup',number:1,address:future.pickup_address,at:future.pickup_at},
    {key:'future-delivery',kind:'delivery',number:1,address:future.delivery_address}].map(stop=>({...stop,arrivedAt:null,arrivalEnabled:true,doneAt:null,pods:[]}));
  const history={...future,id:'00000000-0000-4000-8000-000000000212',load_number:'HISTORY-1',status:'delivered',actual_delivery_date:new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago'}).format(new Date())};
  const historyRoute=futureRoute.map(stop=>({...stop,doneAt:new Date().toISOString()}));
  const guided=withQueue==='open-terminal';
  const openDelivery={...history,id:'00000000-0000-4000-8000-000000000213',load_number:'FINAL-STEP',actual_delivery_date:'2026-08-02'};
  const openRoute=[{...futureRoute[0],doneAt:'2026-08-02T10:00:00Z'},
    {...futureRoute[1],arrivedAt:'2026-08-02T15:00:00Z',terminalWorkflow:true,pods:[{id:documentId,name:'signed.pdf',attachedAt:'2026-08-02T15:30:00Z'}]}];
  const requests = [];
  const errors = [];
  const unexpected = [];
  const sessionUser = {id:driverId,email:'fixture@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
  await context.addInitScript(user => {
    const expires = Math.floor(Date.now()/1000)+3600;
    const part = x=>btoa(JSON.stringify(x)).replaceAll('=','').replaceAll('+','-').replaceAll('/','_');
    const token = part({alg:'HS256',typ:'JWT'})+'.'+part({sub:user.id,exp:expires,role:'authenticated'})+'.c3ludGhldGlj';
    localStorage.setItem('road-ready-leased-operator-v1',JSON.stringify({access_token:token,refresh_token:'fixture',token_type:'bearer',expires_in:3600,expires_at:expires,user}));
    document.addEventListener('click',e=>{
      const a=e.target.closest?.('a[href^="tel:"],a[href^="mailto:"]');
      if(a){e.preventDefault();window.fixtureHandoffs=[...(window.fixtureHandoffs || []),a.href];}
    },true);
  },sessionUser);
  page.on('pageerror',err=>errors.push(err.message));
  await context.routeWebSocket('**/*',ws=>{
    if(new URL(ws.url()).origin.replace(/^ws/,'http')===origin)ws.connectToServer();else ws.close();
  });
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), name=url.pathname.split('/').pop();
    if(url.origin===origin && !url.pathname.startsWith('/api/') && (req.method()==='GET'|| url.pathname.startsWith('/__nextjs')))return route.continue();
    if(url.origin===origin && req.method()==='POST' && url.pathname==='/api/operator/pod/create-upload'){
      const file=req.postDataJSON();
      assert.equal(load.status,'assigned');
      assert.equal(file.loadId,loadId);
      assert.equal(file.fileName,'delivery-2.pdf');
      assert.equal(file.byteSize,fixturePod.length);
      requests.push({name:'reserve-pod',loadId});
      return route.fulfill({json:{uploadId}});
    }
    if(url.origin===origin && req.method()==='POST' && url.pathname==='/api/operator/pod/commit-upload'){
      const selected=stops[2];
      assert.equal(await req.headerValue('x-upload-id'),uploadId);
      assert.equal(await req.headerValue('x-stop-key'),selected.key);
      assert.equal(await req.headerValue('content-type'),'application/pdf');
      assert.deepEqual(await podUploadBytes(req),fixturePod);
      selected.pods=[{id:documentId,name:'delivery-2.pdf',attachedAt:new Date().toISOString()}];
      requests.push({name:'commit-pod',stop:selected.key});
      return route.fulfill({json:{loadId,documentId,stopKey:selected.key,review_status:'PENDING'}});
    }
    if(!url.hostname.endsWith('.supabase.co')){unexpected.push(req.method()+' '+url.pathname);return route.abort();}
    if(req.method()==='OPTIONS')return route.fulfill({status:204});
    let data;
    switch(name){
      case 'rr_lease_open_driver_workspace': data=[operator]; break;
      case 'rr_lease_loads': data=guided ? [future,history,openDelivery] : withQueue ? [future,history,load] : [load]; break;
      case 'rr_lease_driver_route': {
        const id=req.postDataJSON().p_load_id;
        data=id===future.id ? futureRoute : id===history.id ? historyRoute : id===openDelivery.id ? openRoute : stops;
        break;
      }
      case 'rr_driver_notices': data={items:[],total:0}; break;
      case 'rr_lease_documents': data=url.searchParams.has('kind')?null:[];break;
      case 'rr_driver_open_terminal_loads': data=guided ? [openDelivery.id] : [];break;
      case 'rr_lease_step3_pod_status': case 'rr_driver_detention_stops': case 'rr_lease_pod_correction_loads':case 'rr_pickup_attachments':case 'rr_pickup_bol_list': data=[];break;
      case 'rr_start_my_staged_freight': {
        assert.equal(owner,true);
        assert.deepEqual(req.postDataJSON(),{p_load_id:loadId});
        requests.push({name, loadId});
        load.status='assigned';
        data=true;
        break;
      }
      case 'rr_lease_driver_stop_arrive':case 'rr_lease_driver_stop_arrive_at':case 'rr_lease_driver_stop_done': {
        const args=req.postDataJSON();
        assert.equal(args.p_load_id,loadId);
        assert.equal(load.status,'assigned','Only released stops accept arrival and completion writes.');
        const stop=stops.find(s=>s.key===args.p_stop_key); assert.ok(stop);
        requests.push({name,stop:stop.key});
        if(name.endsWith('_done')){stop.doneAt=new Date().toISOString();data=true;}
        else {stop.arrivedAt=args.p_reported_at||new Date().toISOString();stop.officeNotice='queued';data={arrivedAt:stop.arrivedAt,officeNotice:stop.officeNotice};}
        break;
      }
      default: unexpected.push(req.method()+' '+url.pathname);return route.abort();
    }
    return route.fulfill({json:data});
  });
  await page.goto(origin+'/operator',{waitUntil:'domcontentloaded',timeout:35000});
  await page.getByText(guided ? '1 of 2 stops complete' : '0 of 6 stops complete',{exact:true}).waitFor({timeout:20000}).catch(async e=>{console.error(await page.locator('body').innerText(),unexpected,errors);throw e});
  return {page,requests,context,stops,check(){assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);}};
}

async function screen(page, name) {
  if(process.env.QA_SCREEN_DIR)await page.screenshot({
    path:process.env.QA_SCREEN_DIR+'/'+name+'.png',style:'nextjs-portal { visibility: hidden !important; }',
  });
}

const button = (parent,name)=> parent.getByRole('button',{name,exact:true});
const stopList = page=>page.getByRole('list',{name:'Route stops'});
const stopAt = (page,index)=>stopList(page).locator(':scope > li[value="'+(index+1)+'"]');

async function compactActions(page,stop,actions) {
  await page.getByRole('heading',{name:'Active loads'}).evaluate(el=>el.scrollIntoView({block:'start'}));
  const nav = await page.getByRole('navigation',{name:'Operator tabs'}).boundingBox();
  const geometry = {};
  for (const name of actions) {
    const action=stop.getByRole(/^(Email|Call)/.test(name)?'link':'button',{name,exact:true});
    await action.waitFor();
    const box=await action.boundingBox();
    assert.ok(box && nav && box.y >= 0 && box.y+box.height<=nav.y, name+' must fit above the tab bar '+JSON.stringify({box,nav}));
    assert.ok(box.height>=44,name+' must be a mobile touch target.');
    assert.ok(await action.evaluate(el=>{
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }),name+' must be tappable.');
    geometry[name]=Math.round(box.y);
  }
  return geometry;
}

async function neutralEmail(page,stop,requests) {
  const link = stop.getByRole('link',{name:'Email broker',exact:true});
  const url = new URL(await link.getAttribute('href'));
  assert.equal(url.protocol,'mailto:');
  assert.equal(decodeURIComponent(url.pathname),brokerEmail);
  assert.match(url.searchParams.get('subject'),/SCREEN-6/);
  assert.doesNotMatch(url.searchParams.get('body'),/\barrived|completed|delivered\b/i);
  await link.click();
  assert.equal(await page.evaluate(()=>window.fixtureHandoffs.at(-1)),url.href);
  assert.deepEqual(requests,[],'Contacting the broker must not start or advance the trip.');
}

const startDialog=page=>page.getByRole('dialog',{name:'Start load',exact:true});
async function stagedAction(page,control,confirm=false) {
  await control.click();
  const dialog=startDialog(page);
  await dialog.waitFor();
  if(confirm)await button(dialog,'Start load').click();
  else await dialog.getByRole('button',{name:/^(?:Back|Cancel)$/i}).click();
  await dialog.waitFor({state:'hidden'});
}

async function assertArrivalDraft(page,isPickup) {
  const dialog=page.getByRole('dialog',{name:'Arrival email'});
  if (!await dialog.isVisible()) {
    await page.getByRole('button',{name:'Email arrival update',exact:true}).filter({visible:true}).first().press('Enter');
  }
  await dialog.waitFor();
  const url=new URL(await dialog.getByRole('link',{name:'Open in Mail'}).getAttribute('href'));
  assert.equal(decodeURIComponent(url.pathname),brokerEmail);
  assert.match(url.searchParams.get('body'),isPickup?/pickup/i:/delivery/i);
  await dialog.getByRole('button',{name:'Close arrival email'}).click();
}

async function activeRoute(browser,status,height) {
  const {page,requests,context,stops,check}=await visit(browser,status,height);
  try {
    const pickup=stopAt(page,0);
    assert.equal(await pickup.getByRole('link',{name:/Google Maps/i}).count(),0,'A possible site in notes must not become navigation.');
    const shipper=pickup.getByRole('link',{name:'Call shipper',exact:true});
    await shipper.waitFor();
    assert.match(await shipper.getAttribute('href'),/2015550140/);
    const tools=['Arrive at shipper','Email broker','Add BOL','Add POD','Call broker','Call shipper'];
    const geometry=await compactActions(page,pickup,tools);
    assert.equal(await button(pickup,'Arrive at shipper').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 179, 43)');
    assert.equal(await shipper.evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');
    await screen(page,'compact-'+status+'-pickup-'+height);
    await neutralEmail(page,pickup,requests);
    if(status==='staging') {
      assert.equal(await pickup.getByText(/Possible site: Example Metal/).isVisible(),false,'Secondary instructions start collapsed.');
      await pickup.getByRole('button',{name:/Driver instructions/i}).click();
      const notes=page.getByRole('dialog',{name:'Pickup instructions',exact:true});
      const allNotes=await notes.locator('section p').allTextContents();
      assert.equal(allNotes.join(' '),pickupNote,'All words of the instructions remain accessible.');
      const paragraph=notes.locator('section p').first();
      const size=await paragraph.evaluate(p=>parseFloat(getComputedStyle(p).fontSize));
      await button(notes,'Larger text').click();
      assert.ok(await paragraph.evaluate(p=>parseFloat(getComputedStyle(p).fontSize))>size);
      await page.evaluate(()=>{
        window.spoken=[];
        Object.defineProperty(window,'SpeechSynthesisUtterance',{configurable:true,value:class {constructor(text){this.text=text;}}});
        Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{
          cancel(){},speak(message){window.spoken.push(message.text);setTimeout(()=>message.onend(),5);}
        }});
      });
      await button(notes,'Read all').click();
      await button(notes,'Read all').waitFor();
      const speech=await page.evaluate(()=>window.spoken.join(''));
      for(const sentence of allNotes) assert.ok(speech.includes(sentence));

      await button(notes,'Close pickup instructions').click();
      await stagedAction(page,button(pickup,'Arrive at shipper'));
      await stagedAction(page,button(pickup,'Add BOL'));
      assert.deepEqual(requests,[],'Cancel must not start the load or write arrival.');
      await stagedAction(page,button(pickup,'Arrive at shipper'),true);
    } else await button(pickup,'Arrive at shipper').click();
    await assertArrivalDraft(page,true);
    await button(pickup,'Complete pickup').click();
    const delivery=stopAt(page,1);
    await button(delivery,'Arrive at receiver').waitFor();
    assert.equal(await pickup.locator('details').first().evaluate(el=>el.open),false);
    const address=delivery.getByRole('link',{name:/Google Maps/i});
    assert.equal(new URL(await address.getAttribute('href')).searchParams.get('destination'),stops[1].address);
    const toolsDelivery=['Arrive at receiver','Email broker','Add POD','Call broker','Call receiver'];
    await delivery.locator('summary').first().evaluate(el=>el.scrollIntoView({block:'start'}));
    for(const name of toolsDelivery)await delivery.getByRole(/^(Email|Call)/.test(name)?'link':'button',{name,exact:true}).waitFor();
    await screen(page,'compact-'+status+'-delivery-'+height);
    await button(delivery,'Arrive at receiver').click();
    await assertArrivalDraft(page,false);
    assert.deepEqual(requests.filter(r=>r.name==='rr_start_my_staged_freight').length,status==='staging'?1:0);
    assert.deepEqual(requests.filter(r=>r.name.includes('_arrive')).map(r=>r.stop),[stops[0].key,stops[1].key]);
    assert.deepEqual(requests.filter(r=>r.name.endsWith('_done')).map(r=>r.stop),[stops[0].key]);
    check();
    console.log('PASS',status,height,'six stops, pickup → delivery; 375px action tops',geometry);
  } finally {await context.close();}
}

async function stagedDocument(browser,kind) {
  const {page,requests,context,check,stops}=await visit(browser,'staging');
  try {
    const pickup=stopAt(page,0);
    await button(pickup,kind==='bol'?'Add BOL':'Add POD').click();
    let target=stops[0];
    if(kind==='pod'){
      const chooser=page.getByRole('dialog',{name:/Choose delivery for POD/i});
      await chooser.waitFor();
      await screen(page,'compact-staging-pod-delivery-picker');
      assert.deepEqual(requests,[],'Selecting a destination must not start a staged load.');
      await chooser.getByRole('button',{name:/Receiving 2/i}).click();
      target=stops[2];
    }
    const confirmation=startDialog(page);
    await confirmation.waitFor();
    await screen(page,'compact-staging-start-'+kind);
    assert.deepEqual(requests,[],'A document shortcut must wait for explicit owner consent.');
    await button(confirmation,'Start load').click();
    await confirmation.waitFor({state:'hidden'});
    const panel=page.locator('[id="'+(kind==='bol'?'rr-pickup-bol-':'rr-delivery-pod-')+loadId+'-'+target.key+'"]');
    await panel.locator('input[type="file"]').first().waitFor({state:'attached'});
    assert.ok(await panel.evaluate(el=>el.tagName==='DETAILS'? el.open : !!el.querySelector('details[open],form')));
    assert.equal(await panel.locator('input[type="file"]').count(),kind==='bol'?2:1);
    if(kind==='bol') {
      assert.equal(await panel.locator('input[type=file][multiple]').count(),1);
      assert.equal(await panel.locator('input[type=file][capture=environment]').count(),1);
    }
    assert.deepEqual(requests,[{name:'rr_start_my_staged_freight',loadId}],'Opening paperwork may start the chosen load exactly once, without recording arrival.');
    if(kind==='pod'){
      await panel.locator('input[type="file"]').setInputFiles({name:'delivery-2.pdf',mimeType:'application/pdf',buffer:fixturePod});
      await button(panel,'Upload POD').click();
      await page.getByRole('complementary',{name:'POD upload receipt'}).getByText('POD received · Delivery 2').waitFor();
      assert.deepEqual(requests.slice(1),[{name:'reserve-pod',loadId},{name:'commit-pod',stop:target.key}]);
      assert.deepEqual(stops.filter(s=>s.pods.length).map(s=>s.key),[target.key]);
    }
    check();
    console.log('PASS staged',kind.toUpperCase(),'opens the selected stop document controls.');
  } finally {await context.close();}
}

async function stagedDelivery(browser) {
  const {page,requests,context,stops,check}=await visit(browser,'staging',667);
  try {
    const delivery=stopAt(page,3);
    await delivery.locator(':scope > details > summary').click();
    await delivery.getByRole('link',{name:'Call receiver'}).waitFor();
    await neutralEmail(page,delivery,requests);
    await stagedAction(page,button(delivery,'Add POD'));
    await button(delivery,'Arrive at receiver').click();
    await button(delivery,'Confirm arrival').waitFor();
    assert.deepEqual(requests,[],'Checking a later stop must not yet start the load or record arrival.');
    await button(delivery,'Confirm arrival').click();
    const start=startDialog(page);
    await start.waitFor();
    await start.getByText(/record your arrival at delivery 3.*Receiving 3/i).waitFor();
    assert.deepEqual(requests,[],'Future-stop confirmation also requires a deliberate load start.');
    await button(start,'Start load').click();
    await assertArrivalDraft(page,false);
    assert.deepEqual(requests.filter(r=>r.name.includes('_arrive')).map(r=>r.stop),[stops[3].key]);
    assert.equal(requests.filter(r=>r.name==='rr_start_my_staged_freight').length,1);
    check();
    console.log('PASS directly opened staged delivery retains deliberate start and its own arrival.');
  } finally {await context.close();}
}

async function driverQueue(browser) {
  const {page,context,check}=await visit(browser,'assigned',844,true);
  try {
    const current=page.locator('summary').filter({hasText:'Load #SCREEN-6'}).first().locator('..');
    const next=page.locator('details[data-queue="upcoming"]');
    const history=page.locator('details[data-compact]');
    for (const reopen of [false,true]) {
      if (reopen) await page.reload();
      await page.getByRole('heading',{name:'Up next',exact:true}).waitFor();
      await page.getByRole('heading',{name:/Completed loads/}).waitFor();
      await page.getByText('0 of 6 stops complete',{exact:true}).waitFor();
      assert.equal(await current.evaluate(el=>el.open),true);
      assert.equal(await next.evaluate(el=>el.open),false);
      assert.equal(await history.evaluate(el=>el.open),false);
      await history.locator(':scope > summary').getByText('POD missing').waitFor();
      assert.match(await next.locator(':scope > summary').innerText(),/Chicago, IL → Detroit, MI/);
    }
    check();
    console.log('PASS active, upcoming and completed route with missing POD before and after reload.');
  } finally {await context.close();}
}
async function unfinishedDelivery(browser) {
  const {page,context,check}=await visit(browser,'assigned',844,'open-terminal');
  try {
    for (const reload of [false,true]) {
      if(reload) await page.reload();
      const openCard=page.locator('summary').filter({hasText:'Load #FINAL-STEP'}).first().locator('..');
      await openCard.getByText('1 of 2 stops complete',{exact:true}).waitFor();
      assert.equal(await openCard.evaluate(el=>el.open),true);
      assert.equal(await openCard.locator('li[data-current]').getAttribute('value'),'2');
      await page.locator('details[data-queue]').getByText(/Chicago, IL → Detroit, MI/).first().waitFor();
    }
    check();
    console.log('PASS unfinished guided delivery remains the active route after billing delivery and a new week.');
  } finally { await context.close(); }
}

const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH||undefined,headless:true});
try {
  await driverQueue(browser);
  await unfinishedDelivery(browser);
  await activeRoute(browser,'staging',812);
  await activeRoute(browser,'assigned',667);
  await stagedDocument(browser,'bol');
  await stagedDocument(browser,'pod');
  await stagedDelivery(browser);
} finally {await browser.close();}
