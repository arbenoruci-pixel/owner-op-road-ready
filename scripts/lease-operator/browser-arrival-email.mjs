// Run against a local RoadReady server. All data calls and email handoffs use synthetic fixtures.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const origin = new URL(process.env.TEST_OPERATOR_ORIGIN || 'http://127.0.0.1:3000').origin;
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname), 'Use a local RoadReady server.');
const uid = '00000000-0000-4000-8000-000000000001';
const operatorId = '00000000-0000-4000-8000-000000000002';
const loadId = '00000000-0000-4000-8000-000000000003';
const carrierUserId = '00000000-0000-4000-8000-000000000011';
const carrierSpace = {id:'00000000-0000-4000-8000-000000000012',workspace_kind:'carrier',carrier_user_id:carrierUserId,
  company_name:'Fixture office',driver_name:'Fixture owner'};
const deliveredLoadId = '00000000-0000-4000-8000-000000000013';
const operator = {id:operatorId, workspace_kind:'leased', driver_user_id:uid, company_name:'Fixture carrier', driver_name:'Fixture driver'};
const load = {
  id:loadId, operator_id:operatorId, load_number:'FIX-100', broker_name:'Fixture brokerage',
  status:'assigned', load_type:'FREIGHT', pickup_address:'100 Fixture Way, Chicago, IL 60601',
  delivery_address:'200 Fixture Way, Madison, WI 53703', billing_channel:'FIRSTLINE_FACTORED',
  broker_rules:{brokerEmail:'assigned@example.test'}, steps:[],
};
const pickup = {
  key:'pickup-1', kind:'pickup', number:1, place:'Fixture Cold Storage', address:load.pickup_address,
  reference:'PU-FIX-123', zone:'America/Chicago', schedule:'10:00 AM CST', arrivedAt:null, doneAt:null,
  arrivalEnabled:true, arrivalTimeEnabled:true, pods:[],
  note:'Check in at gate 5. Bring the pickup number and trailer number to the guard. Ask for a seal. Use the north entrance.',
};
const delivery = {...pickup,key:'delivery-1',kind:'delivery',place:'Fixture Receiving',address:load.delivery_address,reference:'DEL-100',note:'Ask for receiving.'};
const previousPodId = '00000000-0000-4000-8000-000000000021';
const previousPodName = 'delivery-1-signed.pdf';
const previousPodBytes = Buffer.from('%PDF-1.4\nSynthetic signed Delivery 1 POD\n%%EOF');

// WebKit reports null for intercepted File request bodies. Keep the exact, immutable
// File passed to fetch, scoped to the upload and stop. Never substitute fixture bytes.
export async function capturePodUploads(context) {
  await context.addInitScript(()=>{
    const send=window.fetch;
    window.fixturePodBodies=new Map();
    window.fetch=function(resource,init) {
      if (init?.body instanceof Blob && init.method==='POST'
          && ['/api/operator/pod/commit-upload','/api/operator/pod/save-assigned'].includes(new URL(resource,location.href).pathname)) {
        const headers=new Headers(init.headers);
        const key=JSON.stringify([headers.get('x-request-id') || headers.get('x-upload-id'),headers.get('x-stop-key')]);
        window.fixturePodBodies.set(key,init.body);
      }
      return send.apply(this,arguments);
    };
  });
}

export async function podUploadBytes(req) {
  const bytes=req.postDataBuffer();
  if (bytes!==null) return bytes;
  const key=JSON.stringify([await req.headerValue('x-request-id') || await req.headerValue('x-upload-id'),await req.headerValue('x-stop-key')]);
  const captured=await req.frame().evaluate(async key=>{
    const body=window.fixturePodBodies.get(key);
    window.fixturePodBodies.delete(key);
    if (!(body instanceof Blob)) throw Error('Missing original POD upload body');
    return Array.from(new Uint8Array(await body.arrayBuffer()));
  },key);
  return Buffer.from(captured);
}

export async function visit(browser, viewport, options = {}) {
  const context = options.context || await browser.newContext({viewport, isMobile:true, hasTouch:true, serviceWorkers:options.serviceWorkers || 'block'});
  if (options.capturePod) await capturePodUploads(context);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const office = options.profile === 'carrier';
  const sessionUser = {id:office ? carrierUserId : uid, email:office ? (options.officeEmail || 'office@example.test') : 'driver@example.test',
    aud:'authenticated', role:'authenticated', app_metadata:{}, user_metadata:{}};
  await context.addInitScript(({sessionUser, arrivalPod, seedSessionOnce, seedSession}) => {
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.fixtureClipboard=text;}}});
    if (arrivalPod) {
      Object.defineProperty(navigator,'canShare',{value:data=>Boolean(data.files?.length)});
      Object.defineProperty(navigator,'share',{value:async ({files,title,text})=>{
        window.fixtureSharedMessage = {title,text};
        window.fixtureSharedFiles=await Promise.all(files.map(async file=>({
          name:file.name, type:file.type, contents:await file.text(),
        })));
      }});
    }
    document.addEventListener('click', event => {
      const anchor = event.target.closest?.('a[href^="mailto:"],a[href^="tel:"]');
      if (anchor) {
        event.preventDefault();
        window.fixtureHandoffs = [...(window.fixtureHandoffs || []), anchor.href];
      }
    }, true);
    if (!seedSession || (seedSessionOnce && localStorage.getItem('rr-fixture-session-seeded'))) return;
    const expires_at = Math.floor(Date.now()/1000) + 3600;
    const segment = data => btoa(JSON.stringify(data)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_');
    const token = segment({alg:'HS256',typ:'JWT'}) + '.' + segment({sub:sessionUser.id,exp:expires_at,role:'authenticated'}) + '.c3ludGhldGlj';
    localStorage.setItem('road-ready-leased-operator-v1',JSON.stringify({access_token:token,refresh_token:'fixture',token_type:'bearer',expires_in:3600,expires_at,user:sessionUser}));
    if (seedSessionOnce) localStorage.setItem('rr-fixture-session-seeded','1');
  }, {sessionUser,arrivalPod:Boolean(options.arrivalPod),seedSessionOnce:Boolean(options.seedSessionOnce),seedSession:options.seedSession!==false});
  const stops = [{...pickup}, {...delivery}];
  const deliveredAt = new Date().toISOString();
  const historyStops = [
    {...pickup, place:'Completed shipper', address:'101 Main St, Dallas, TX 75201'},
    {...delivery, place:'Completed receiver', address:'202 Main St, Austin, TX 78701', doneAt:deliveredAt},
  ];
  if (options.carrierStops) {
    stops[0].doneAt = deliveredAt;
    const drop = historyStops[1];
    historyStops.push({...drop, key:'delivery-2', number:2}, {...drop, key:'delivery-3', number:3});
    for (const stop of historyStops.slice(1)) stop.pods = [{id:'pod-'+stop.key,name:'signed.pdf',attachedAt:deliveredAt}];
  }
  if (options.pickupTools) {
    stops[0].address = pickup.place + ', ' + pickup.address;
    stops[0].note = 'PO # 000781. Call shipper at 312-555-0136 before arrival. Call broker at 312-555-0101 for a delay.';
    stops[1].note = 'Receiving desk 608-555-0190. Ask for receiving.';
  }
  if (options.multiStop) stops.push({...delivery,key:'delivery-2',number:2,place:'Westside Distribution',address:'300 Fixture Lane, Madison, WI 53704',reference:'DEL-200'});
  const podMailRequests = [];
  const podStatusChecks = [];
  if (options.arrivalPod) {
    stops.forEach((stop, index) => { stop.key = String(index + 1).repeat(32) + '-1'; });
    stops[0].doneAt = deliveredAt;
    stops[1].doneAt = deliveredAt;
    stops[1].pods = [
      {id:previousPodId,name:previousPodName,attachedAt:deliveredAt,original:true,rejected:false},
      {id:'00000000-0000-4000-8000-000000000022',name:'rejected.pdf',attachedAt:deliveredAt,original:true,rejected:true},
    ];
    stops[2].address += ' USA';
    stops[2].note = 'Receiver email: westside@example.test';
  }
  if (options.podDates) {
    const {prior,current,corrected} = options.podDates;
    // An older assignment can still show an arrived pickup after every delivery has its POD.
    stops[0].arrivedAt = prior;
    stops[1].pods = [{id:'first-pod',name:'first.pdf',attachedAt:prior}];
    stops[2].pods = [{id:'last-pod',name:'last.pdf',attachedAt:corrected ? prior : current,rejected:corrected}];
    if (corrected) stops[2].pods.push({id:'replacement-pod',name:'correction.pdf',attachedAt:current});
  }
  options.configureStops?.(stops);
  const completions = [];
  const bolRequests = [];
  const savedBols = new Map();
  const reviewRequests = [];
  const attachmentRequests = [];
  let bolBytes;
  const bolId = '00000000-0000-4000-8000-000000000005';
  const reviewUrl = 'https://owner-op-road-ready.vercel.app/bol-review#00000000-0000-4000-8000-000000000099';
  let failCompletion = Boolean(options.failCompletion);
  if (options.facility) stops[0].note += '\nShipper email: shipper@example.test';
  if (options.arrived) stops[0].arrivedAt = '2026-12-02T16:00:00Z';
  if (options.timeEnabled === false) stops[0].arrivalTimeEnabled = false;
  if (options.autoBroker) for (const stop of stops) stop.autoBrokerArrivalEnabled=true;
  let arrivals = 0;
  const unexpected = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.routeWebSocket('**/*', ws => {
    if (new URL(ws.url()).host === new URL(origin).host) ws.connectToServer();
    else ws.close();
  });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (options.intercept && await options.intercept({req,url,route,stops})) return;
    if (office && url.origin === origin && ['/api/operator/intake/review','/api/operator/imports/review'].includes(url.pathname) && req.method() === 'GET') return route.fulfill({json:{}});
    if (url.origin === origin && (req.method() === 'GET' || url.pathname.startsWith('/__nextjs')) && !url.pathname.startsWith('/api/')) return route.continue();
    if (url.origin === origin && url.pathname === '/api/operator/bol/review-link' && req.method() === 'POST') {
      assert.deepEqual(req.postDataJSON(),{loadId,stopKey:pickup.key,documentId:bolId});
      assert.ok([...savedBols.values()].some(doc => doc.id === bolId),'Only a durable pickup BOL may be shared.');
      reviewRequests.push(req.postDataJSON());
      return route.fulfill({json:{url:reviewUrl,recipient:'assigned@example.test',cc:'nartaexpress@hotmail.com',
        expiresAt:new Date(Date.now()+72*3600_000).toISOString()}});
    }
    const name = url.pathname.split('/').pop();
    let data;
    if (!url.hostname.endsWith('.supabase.co')) {
      unexpected.push(req.method() + ' ' + url.pathname);
      return route.abort();
    }
    if (req.method() === 'OPTIONS') return route.fulfill({status:204});
    switch (name) {
      case 'rr-arrival-pod-mail': {
        assert.ok(options.arrivalPod);
        assert.equal(req.method(),'POST');
        assert.equal(url.pathname,'/functions/v1/rr-arrival-pod-mail');
        const token=req.headers().authorization?.split(' ')[1];
        assert.equal(JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub,sessionUser.id);
        const {statusOnly,...payload}=req.postDataJSON();
        assert.deepEqual(payload,{loadId, stopKey:stops[2].key, documentIds:[previousPodId],
          recipient:load.broker_rules.brokerEmail, arrivedAt:stops[2].arrivedAt});
        if (statusOnly === undefined) podMailRequests.push(payload);
        else {
          assert.equal(statusOnly,true);
          podStatusChecks.push(payload);
        }
        data={status:statusOnly ? 'accepted' : options.arrivalPod, recipient:payload.recipient};
        break;
      }
      case 'rr_company_my_offices': data=office?[{owner_id:carrierUserId,role:'owner'}]:[];break;
      case 'rr_lease_open_driver_workspace':
        data = office ? [carrierSpace,{...operator,carrier_user_id:carrierUserId}] : [options.owner ? {...operator,workspace_kind:'carrier',driver_user_id:null,carrier_user_id:uid} : operator];
        break;
      case 'rr_lease_loads':
        if (options.emptyLoads) {data=[];break;}
        if (options.profile) {
          data = url.searchParams.get('operator_id') !== 'eq.'+operator.id ? [] : [load,
            {...load, id:deliveredLoadId, load_number:'Delivered fixture', pickup_address:'101 Main St, Dallas, TX 75201', delivery_address:'202 Main St, Austin, TX 78701'}];
          if (office && data.length && url.searchParams.get('status') !== 'neq.staging') {
            data.push({...load,id:'00000000-0000-4000-8000-000000000014',status:'staging',load_number:'PRIVATE-OFFICE-DRAFT'});
          }
          break;
        }
        data = [{...load,load_number:options.ratecon ? 'TEST-FIX-100' : load.load_number,broker_rules:{
        ...(options.broker === false ? {} : load.broker_rules),
        ...(options.phone ? {brokerPhone:options.phone} : {}),
      }}]; break;
      case 'rr_lease_driver_route':
        data = req.postDataJSON().p_load_id === deliveredLoadId ? historyStops : stops;
        break;
      case 'rr_pod_delivery_outcomes': data=[]; break;
      case 'rr_driver_stop_mail_receipts': data=[]; break;
      case 'rr_driver_open_terminal_loads': data=[]; break;
      case 'rr_driver_notices': data = {items:[],total:0}; break;
      case 'rr_lease_documents':
        if (options.arrivalPod && url.searchParams.has('id')) {
          assert.equal(url.searchParams.get('load_id'),'eq.'+loadId);
          assert.equal(url.searchParams.get('kind'),'eq.pod');
          assert.equal(url.searchParams.get('operator_visible'),'eq.true');
          assert.ok(url.searchParams.get('id').includes(previousPodId));
          const doc = {id:previousPodId,load_id:loadId,kind:'pod',file_name:previousPodName,
            storage_backend:'database',is_ready:true,operator_visible:true,chunk_count:1,mime_type:'application/pdf',
            byte_size:previousPodBytes.length,sha256:createHash('sha256').update(previousPodBytes).digest('hex')};
          data = req.headers().accept?.includes('vnd.pgrst.object') ? doc : [doc];
          break;
        }
        if (options.profile && url.searchParams.get('load_id') === 'eq.'+loadId) {
          data = [{id:'public-pod',kind:'pod',file_name:'driver-visible.pdf',is_ready:true}];
          if (office && url.searchParams.get('operator_visible') !== 'eq.true') data.push({id:'internal',kind:'carrier',file_name:'office-only.pdf',is_ready:true});
          break;
        }
        data = url.searchParams.has('kind') ? (options.ratecon?.doc || null) : options.ratecon ? [options.ratecon.doc] : [];
        break;
      case 'rr_company_scan_read': data={revision:0,corrected:false}; break;
      case 'rr_lease_download_chunk':
        if (options.pickupTools && req.postDataJSON().p_document_id===bolId) {
          assert.equal(req.postDataJSON().p_index,0);
          data=bolBytes; break;
        }
        if (options.arrivalPod) {
          assert.deepEqual(req.postDataJSON(),{p_document_id:previousPodId,p_index:0});
          data=previousPodBytes.toString('base64');
          break;
        }
        assert.equal(req.postDataJSON().p_document_id,options.ratecon.doc.id);
        data = options.ratecon.encoded;
        break;
      case 'rr_ratecon_driver_test': {
        const args = req.postDataJSON();
        assert.equal(args.p_document,options.ratecon.doc.id);
        assert.equal(args.p_hash,options.ratecon.doc.sha256);
        if (args.p_signer) options.ratecon.receipt = {signer:args.p_signer,accepted_at:new Date().toISOString()};
        data = options.ratecon.receipt;
        break;
      }
      case 'rr_lease_step3_pod_status':
        data = options.podDates?.corrected ? [
          {load_id:loadId,document_id:'last-pod',review_status:'REJECTED'},
          {load_id:loadId,document_id:'replacement-pod',review_status:'PENDING'},
        ] : [];
        break;
      case 'rr_driver_bol_mail_status':
        assert.equal(req.postDataJSON().p_document_id,bolId);
        data={status:attachmentRequests.length?'accepted':'ready',recipient:'assigned@example.test'}; break;
      case 'rr-broker-bol':
        assert.deepEqual(req.postDataJSON(),{loadId,stopKey:pickup.key,recipient:'assigned@example.test',documentId:bolId});
        attachmentRequests.push(req.postDataJSON());
        data={status:'accepted',recipient:'assigned@example.test'};break;
      case 'rr_pickup_attachments': case 'rr_pickup_bol_list':
        data = req.postDataJSON().p_stop_key === pickup.key ? [...savedBols.values()] : [];
        break;
      case 'rr_pickup_attachment_file': {
        const body = req.postDataJSON();
        assert.equal(body.p_kind,'bol');
        assert.equal(body.p_load_id,loadId);
        assert.equal(body.p_stop_key,pickup.key);
        assert.equal(body.p_sha256,createHash('sha256').update(Buffer.from(body.p_base64,'base64')).digest('hex'));
        assert.equal(body.p_mime,'application/pdf');
        bolRequests.push(body.p_request_id);
        bolBytes=body.p_base64;
        const existing = savedBols.get(body.p_request_id);
        if (existing) assert.equal(existing.sha256,body.p_sha256);
        else savedBols.set(body.p_request_id,{id:bolId,load_id:loadId,kind:'bol',attachment_kind:body.p_kind,file_name:body.p_file_name,
          storage_backend:'database',chunk_count:1,mime_type:body.p_mime,byte_size:Buffer.from(body.p_base64,'base64').length,sha256:body.p_sha256,is_ready:true});
        // File landed on the server, but the first upload confirmation did not reach the driver.
        if (options.retryBol && bolRequests.length === 1) return route.fulfill({status:503,json:{message:'Fixture upload receipt unavailable'}});
        data = savedBols.get(body.p_request_id);
        break;
      }
      case 'rr_driver_detention_stops':
      case 'rr_lease_pod_correction_loads': data = []; break;
      case 'rr_lease_step3_worklist':
      case 'rr_lease_step3_company_summary': data = {}; break;
      case 'rr_lease_step3_firstline_proofs':
      case 'rr_company_billing_status':
      case 'rr_lease_pod_invoice_drafts': data = []; break;
      case 'rr_lease_driver_stop_done': {
        const body = req.postDataJSON();
        assert.ok(body.p_load_id === loadId || (office && body.p_load_id === deliveredLoadId));
        const routeStops = body.p_load_id === deliveredLoadId ? historyStops : stops;
        const stop = routeStops.find(stop => stop.key === body.p_stop_key);
        assert.ok(stop);
        if (office) {
          const token = req.headers().authorization.split(' ')[1];
          assert.equal(JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub, carrierUserId);
        }
        if (failCompletion) {
          failCompletion = false;
          return route.fulfill({status:409,json:{code:'40001',message:'Fixture stop was not saved. Retry.'}});
        }
        stop.doneAt ||= new Date().toISOString();
        completions.push(stop.key);
        data = true;
        break;
      }
      case 'rr_lease_driver_stop_arrive': case 'rr_lease_driver_stop_arrive_at': case 'rr_driver_stop_arrive_notify': {
        const body = req.postDataJSON();
        assert.equal(body.p_load_id,loadId);
        const stop = stops.find(stop => stop.key === body.p_stop_key);
        assert.ok(stop);
        arrivals++;
        stop.arrivedAt = body.p_reported_at || new Date().toISOString();
        stop.officeNotice = 'queued';
        assert.equal(name==='rr_driver_stop_arrive_notify',Boolean(options.autoBroker),'Only new clients request automatic broker delivery.');
        if (name==='rr_driver_stop_arrive_notify') stop.brokerArrivalNotice=options.broker===false ? 'missing' : 'queued';
        if (name==='rr_driver_stop_arrive_notify' && stop.arrivalNotifyEmail) stop.facilityArrivalNotice='queued';
        assert.ok(!Object.hasOwn(body,'recipient') && !Object.hasOwn(body,'arrivalNotifyEmail'),'The driver never chooses an automatic recipient.');
        data = {arrivedAt:stop.arrivedAt,officeNotice:stop.officeNotice,brokerArrivalNotice:stop.brokerArrivalNotice,
          facilityArrivalNotice:stop.facilityArrivalNotice};
        break;
      }
      case 'rr_lease_settlements':
      case 'rr_lease_settlement_totals':
      case 'rr_lease_wallet_documents':
      case 'rr_lease_wallet_requirements':
      case 'rr_lease_adjustments':
      case 'rr_lease_driver_weekly_cost_rates':
      case 'rr_lease_maintenance_receipt_history':
        assert.ok(office);
        data = [];
        break;
      default: unexpected.push(req.method() + ' ' + url.pathname); return route.abort();
    }
    return route.fulfill({json:data});
  });
  await options.beforeNavigate?.({page,context,sessionUser});
  await page.goto(origin + '/operator',{waitUntil:'domcontentloaded',timeout:30000});
  const ready = options.emptyLoads || options.podDates || office ? 'No assigned loads.' : options.arrivalPod ? stops[2].place : pickup.place;
  if (options.ready !== false) await page.getByText(ready,{exact:true}).first().waitFor({timeout:15000}).catch(async error => {
    console.error(await page.locator('body').innerText(), unexpected, errors); throw error;
  });
  return {page, context, sessionUser, stops, completions, bolRequests, savedBols, attachmentRequests, reviewRequests, reviewUrl, podMailRequests, podStatusChecks, arrivals:() => arrivals, check() {
    assert.deepEqual(errors,[]);
    assert.deepEqual(unexpected,[]);
  }};
}

async function driverProfilePreview(browser) {
  const viewport = {width:375,height:667};
  const driver = await visit(browser,viewport,{profile:'driver'});
  const office = await visit(browser,viewport,{profile:'carrier'});
  try {
    const profile = office.page.locator('summary').filter({hasText:/^Profile$/});
    await profile.click();
    await office.page.getByLabel('Workspace').selectOption(operator.id);
    for (const fixture of [driver,office]) {
      const {page} = fixture;
      const tabs = page.getByRole('navigation',{name:'Operator tabs'});
      assert.deepEqual(await tabs.getByRole('button').allTextContents(), ['LOAD','PAY','DOCS','TRUCK']);
      await page.locator('[data-driver-portal="true"]').waitFor();
      await page.getByText(pickup.place,{exact:true}).waitFor();
      const row = page.locator('details[data-compact] > summary').filter({hasText:'Dallas, TX → Austin, TX'});
      await row.getByText(/POD missing/).waitFor();
      assert.equal(await row.evaluate(el=>el.parentElement.open),false);
      assert.equal(await page.getByText('PRIVATE-OFFICE-DRAFT',{exact:false}).count(),0);
      assert.equal(await page.getByText('office-only.pdf',{exact:false}).count(),0);
      assert.ok(await page.getByText('driver-visible.pdf',{exact:false}).count());
    }
    const currentStage = page => page.locator('li[data-current] > details > summary').first().innerText();
    assert.equal(await currentStage(office.page), await currentStage(driver.page));
    assert.equal(await driver.page.getByRole('button',{name:'Arrive at shipper'}).first().isEnabled(),true);
    assert.equal(await office.page.locator('button:enabled').filter({hasText:'Arrive at shipper'}).count(),0);
    const activePickup=office.page.getByRole('listitem').filter({hasText:pickup.place});
    const addBol=activePickup.getByRole('button',{name:'Add BOL',exact:true});
    assert.equal(await addBol.isEnabled(),true,'The office can add paperwork to an active driver load.');
    assert.equal(await addBol.getAttribute('aria-controls'),'rr-pickup-bol-'+loadId+'-'+pickup.key);
    assert.equal(await activePickup.getByRole('button',{name:'Add POD',exact:true}).isDisabled(),true);
    const menu = office.page.getByRole('navigation',{name:'Operator tabs'});
    await menu.getByRole('button',{name:'PAY'}).click();
    await office.page.getByRole('heading',{name:'Weekly pay',exact:true}).waitFor();
    await menu.getByRole('button',{name:'DOCS'}).click();
    await office.page.getByRole('heading',{name:'Documents',exact:true}).waitFor();
    await menu.getByRole('button',{name:'TRUCK'}).click();
    await office.page.getByRole('heading',{name:'Truck maintenance',exact:true}).waitFor();
    assert.equal(await office.page.getByRole('button',{name:'Manual entry'}).isDisabled(),true);
    await profile.click();
    assert.equal(await office.page.getByRole('button',{name:'Enable load alerts'}).count(),0);
    await office.page.getByRole('button',{name:'Company control'}).click();
    await office.page.getByRole('heading',{name:'Company control · private'}).waitFor();
    await profile.click();
    await office.page.getByLabel('Workspace').selectOption(carrierSpace.id);
    await office.page.getByText('No assigned loads.',{exact:true}).waitFor();
    assert.equal(office.arrivals(),0);
    assert.deepEqual(office.completions,[]);
    driver.check(); office.check();
  } finally {
    await Promise.all([driver.context.close(),office.context.close()]);
  }
}

async function carrierConfirmsStops(browser) {
  const {page,context,completions,arrivals,check} = await visit(browser,{width:375,height:667},{
    profile:'carrier', carrierStops:true, failCompletion:true,
  });
  try {
    const profile = page.locator('summary').filter({hasText:/^Profile$/});
    await profile.click();
    await page.getByLabel('Workspace').selectOption(operatorId);
    const compactRow = route => page.locator('details[data-compact] > summary').filter({hasText:route});
    const history = compactRow('Dallas, TX → Austin, TX');
    const missing = history.getByText('Pickup completion missing');
    await missing.waitFor();
    await history.tap();
    const pickupRow = history.locator('..').getByLabel('Completed load details').locator('details').filter({has:page.locator('summary').filter({hasText:'Completed shipper'})}).first();
    const complete = pickupRow.getByRole('button',{name:'Complete pickup',exact:true});
    assert.equal(await complete.isEnabled(),true);
    assert.equal(await pickupRow.getByRole('button',{name:'Add BOL',exact:true}).isDisabled(),true,
      'A historical completed load remains read-only for pickup paperwork.');
    await complete.tap();
    await pickupRow.getByRole('alert').waitFor();
    assert.equal(await missing.isVisible(),true,'A failed completion must leave the warning actionable.');
    assert.deepEqual(completions,[]);
    await complete.tap();
    await missing.waitFor({state:'detached'});
    assert.deepEqual(completions,[pickup.key]);
    assert.equal(await complete.count(),0);

    const receiver = page.getByRole('listitem').filter({hasText:delivery.place});
    const finishDelivery = receiver.getByRole('button',{name:'Complete delivery',exact:true});
    assert.equal(await finishDelivery.isEnabled(),true);
    assert.equal(await receiver.getByRole('button',{name:'Arrive at receiver',exact:true}).isDisabled(),true);
    await finishDelivery.tap();
    const newlyDelivered = compactRow('Chicago, IL → Madison, WI');
    await newlyDelivered.getByText('POD missing').waitFor();
    assert.deepEqual(completions,[pickup.key,delivery.key]);
    await profile.click();
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await history.waitFor();
    assert.doesNotMatch(await history.innerText(),/missing/i);
    assert.equal(await newlyDelivered.getByText('POD missing').isVisible(),true);
    assert.equal(arrivals(),0);
    assert.deepEqual(completions,[pickup.key,delivery.key]);
    check();
  } finally { await context.close(); }
}

async function historyWeekForPods(browser) {
  const current = new Date();
  const prior = new Date(current.getTime() - 7 * 86400000);
  for (const corrected of [false,true]) {
    const {page,context,check} = await visit(browser,{width:375,height:667},{
      multiStop:true,podDates:{prior:prior.toISOString(),current:current.toISOString(),corrected},
    });
    try {
      const completed = page.locator('details[data-compact] > summary').filter({hasText:'Chicago, IL → Madison, WI'});
      const emptyWeek = page.getByText('No completed loads in this week.');
      await (corrected ? emptyWeek : completed).waitFor();
      if (!corrected) await completed.getByText('Pickup completion missing').waitFor();
      await page.locator('summary').filter({hasText:/^Week of/}).click();
      const week = page.getByLabel('Week',{exact:true});
      const lastWeek = new Date((await week.inputValue()) + 'T12:00:00Z');
      lastWeek.setUTCDate(lastWeek.getUTCDate()-7);
      await week.fill(lastWeek.toISOString().slice(0,10));
      await (corrected ? completed : emptyWeek).waitFor();
      if (corrected) await completed.getByText('Pickup completion missing').waitFor();
      check();
    } finally {await context.close();}
  }
}

async function acceptTrainingLoad(browser) {
  const {PDFDocument} = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Synthetic rate confirmation');
  const bytes = Buffer.from(await pdf.save());
  const ratecon = {
    doc:{id:'00000000-0000-4000-8000-000000000004',file_name:'fixture-rate.pdf',kind:'ratecon',is_current:true,
      revision:1,storage_backend:'database',is_ready:true,chunk_count:1,mime_type:'application/pdf',
      byte_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')},
    encoded:bytes.toString('base64'),receipt:{accepted_at:null},
  };
  const {page,context,check} = await visit(browser,{width:375,height:667},{ratecon});
  try {
    await page.getByText('Needs your review',{exact:true}).waitFor();
    const receiver = page.getByRole('listitem').filter({hasText:delivery.place});
    await receiver.locator('summary').first().tap();
    await page.getByRole('button',{name:'Rate Con PDF'}).tap();
    const dialog = page.getByRole('dialog',{name:'Rate confirmation'});
    await dialog.getByRole('img',{name:'Page 1 of 1'}).waitFor({timeout:30000});
    await dialog.getByRole('button',{name:'Close',exact:true}).tap();
    await page.getByRole('textbox',{name:'Your full name'}).fill('Example Driver');
    await page.getByRole('checkbox',{name:/I reviewed this rate/}).check();
    await page.getByRole('button',{name:'Agree & sign test confirmation'}).tap();
    await page.getByText('Accepted',{exact:true}).waitFor();
    const pickupRow = page.getByRole('listitem').filter({hasText:pickup.place});
    await pickupRow.locator(':scope > details[open]').waitFor();
    assert.equal(await receiver.locator(':scope > details[open]').count(),0);
    await checkButton(page,pickupRow.getByRole('button',{name:'Arrive at shipper'}));
    assert.equal(ratecon.receipt.signer,'Example Driver');
    check();
  } finally {await context.close();}
}

async function checkButton(page, button) {
  const box = await button.boundingBox();
  const navigation = await page.getByRole('navigation',{name:'Operator tabs'}).boundingBox();
  assert.ok(box && navigation, 'Both the action and driver navigation are rendered.');
  assert.ok(box.y >= 0 && box.y + box.height <= navigation.y, 'Action needs scrolling: ' + JSON.stringify({box,navigation}));
  assert.ok(box.height >= 44, 'Mobile action is at least 44 CSS pixels high.');
  assert.ok(await button.evaluate(el => {
    const {x,y,width,height} = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width/2,y + height/2));
  }), 'The action is unobstructed.');
  return {y:Math.round(box.y),height:Math.round(box.height)};
}

async function pickupBolHandoff(browser) {
  const {page,context,check,bolRequests,savedBols,attachmentRequests,reviewRequests,reviewUrl,arrivals} = await visit(browser,
    {width:375,height:667},{pickupTools:true,phone:'312-555-0101',multiStop:true,retryBol:true,facility:true});
  try {
    const pickupRow = page.getByRole('listitem').filter({hasText:pickup.place});
    const maps = pickupRow.getByRole('link',{name:/Open pickup in Google Maps/i});
    const destination = new URL(await maps.getAttribute('href'));
    assert.equal(destination.searchParams.get('destination'),pickup.address);
    assert.ok(!(await maps.innerText()).includes(pickup.place));
    await pickupRow.getByText(pickup.reference,{exact:true}).waitFor();
    await pickupRow.getByText('000781',{exact:true}).waitFor();
    const shipper = pickupRow.getByRole('link',{name:'Call shipper',exact:true});
    assert.equal(await shipper.getAttribute('href'),'tel:+13125550136');
    assert.equal(await pickupRow.getByRole('link',{name:'Call broker',exact:true}).getAttribute('href'),'tel:+13125550101');
    const arrive = pickupRow.getByRole('button',{name:'Arrive at shipper',exact:true});
    const addBol = pickupRow.getByRole('button',{name:'Add BOL',exact:true});
    console.log('Pickup with PO and calls',await checkButton(page,arrive),'BOL tool',await checkButton(page,addBol));
    if (process.env.QA_SCREEN_DIR) await page.screenshot({path:process.env.QA_SCREEN_DIR+'/pickup-tools.png',style:'nextjs-portal {display:none !important}'});
    await pickupRow.getByRole('button',{name:'Copy pickup address',exact:true}).tap();
    assert.equal(await page.evaluate(() => window.fixtureClipboard),pickup.address);
    await arrive.tap();
    await pickupRow.getByRole('button',{name:'Email arrival update'}).tap();
    const arrival = page.getByRole('dialog',{name:'Arrival email'});
    const arrived = new URL(await arrival.getByRole('link',{name:'Open in Mail'}).getAttribute('href'));
    assert.equal(arrived.pathname,'assigned@example.test');
    if (process.env.QA_SCREEN_DIR) await page.screenshot({path:process.env.QA_SCREEN_DIR+'/arrival-draft.png',style:'nextjs-portal {display:none !important}'});
    await arrival.getByRole('button',{name:'Close arrival email'}).tap();
    assert.equal(arrivals(),1);
    const arrivalHandoffs = await page.evaluate(() => window.fixtureHandoffs || []);
    assert.deepEqual(arrivalHandoffs,[],'Viewing a legacy draft does not launch the driver’s mail app.');

    await addBol.tap();
    const file = {name:'pickup-fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nFixture BOL only\n%%EOF')};
    await pickupRow.locator('input[type=file][aria-label="Choose pickup BOL file"]').setInputFiles(file);
    const save = pickupRow.getByRole('button',{name:'Save BOL',exact:true});
    await save.tap();
    await pickupRow.getByRole('alert').filter({hasText:/could not confirm the upload/i}).waitFor();
    const draft = page.getByRole('dialog',{name:'BOL review email'});
    assert.equal(await draft.isVisible(),false,'A driver cannot email unconfirmed paperwork.');
    assert.equal(reviewRequests.length,0);
    assert.deepEqual(await page.evaluate(() => window.fixtureHandoffs||[]),arrivalHandoffs);
    await save.tap();
    const attachment=page.getByRole('dialog',{name:'Email BOL to broker'});
    await pickupRow.locator('[data-pickup-saved]').waitFor();
    assert.equal(await attachment.count(),0,'Saving the BOL leaves the document picker available.');
    await pickupRow.getByRole('button',{name:'Email BOL to broker',exact:true}).tap();
    await attachment.getByRole('button',{name:'Send with BOL'}).waitFor();
    await attachment.getByText(file.name,{exact:true}).waitFor();
    assert.equal(attachmentRequests.length,0,'Saving the original never sends it to the broker.');
    await attachment.getByRole('button',{name:'Send with BOL'}).tap();
    await attachment.getByText('Submitted to the broker from Narta.').waitFor();
    assert.equal(attachmentRequests.length,1);
    await attachment.getByRole('button',{name:'Close',exact:true}).tap();
    await pickupRow.getByRole('button',{name:'Share BOL by secure link',exact:true}).tap();
    await draft.waitFor();
    const open = draft.getByRole('link',{name:'Open in Mail'});
    const href = await open.getAttribute('href');
    const mail = new URL(href);
    assert.equal(mail.protocol,'mailto:');
    assert.equal(mail.pathname,'assigned@example.test');
    assert.equal(mail.searchParams.get('cc'),'nartaexpress@hotmail.com');
    assert.match(mail.searchParams.get('subject'),/FIX-100/);
    const body = mail.searchParams.get('body');
    assert.ok(body.includes(reviewUrl));
    assert.match(body,/review|check/i);
    assert.match(body,/depart|leave|proceed/i);
    if (process.env.QA_SCREEN_DIR) await page.screenshot({path:process.env.QA_SCREEN_DIR+'/bol-draft.png',style:'nextjs-portal {display:none !important}'});
    assert.equal(savedBols.size,1);
    assert.equal(bolRequests.length,2);
    assert.equal(bolRequests[0],bolRequests[1]);
    assert.equal(arrivals(),1);
    assert.deepEqual(await page.evaluate(() => window.fixtureHandoffs||[]),[],'Reviewing a secure link never launches Mail.');
    const attach = draft.getByRole('button',{name:'Attach the original file instead'});
    await attach.tap();
    const download = draft.getByRole('link',{name:'Save original file'});
    await download.waitFor();
    assert.equal(await download.getAttribute('download'),file.name);
    await draft.getByRole('button',{name:'Use the BOL link'}).tap();
    await open.tap();
    assert.equal(await page.evaluate(() => window.fixtureHandoffs.at(-1)),href);
    await draft.getByRole('button',{name:/close/i}).tap();
    await page.reload();
    await addBol.tap();
    await pickupRow.getByRole('button',{name:'Email BOL to broker'}).tap();
    await attachment.getByText('Submitted to the broker from Narta.').waitFor();
    assert.equal(await attachment.getByRole('button',{name:'Send with BOL'}).count(),0);
    await attachment.getByRole('button',{name:'Close',exact:true}).tap();
    await pickupRow.getByRole('button',{name:'Share BOL by secure link',exact:true}).tap();
    await draft.waitFor();
    assert.equal(new URL(await draft.getByRole('link',{name:'Open in Mail'}).getAttribute('href')).pathname,'assigned@example.test');
    assert.equal(bolRequests.length,2,'Reopening the review email never resubmits the upload.');
    assert.deepEqual(await page.evaluate(() => window.fixtureHandoffs || []),[],'Reviewing a previously saved BOL never auto-launches Mail.');
    await draft.getByRole('button',{name:/close/i}).tap();
    await pickupRow.getByRole('button',{name:'Complete pickup',exact:true}).tap();
    const next = page.getByRole('listitem').filter({hasText:delivery.place});
    await next.locator('details[open]').first().waitFor();
    assert.equal(await next.getByRole('link',{name:'Call receiver',exact:true}).count(),0,'A listed phone without a call instruction is not a quick dial.');
    check();
  } finally {await context.close();}
}

async function guidedStops(browser, owner) {
  const {page,context,completions,check} = await visit(browser,{width:375,height:667},{
    owner, multiStop:true, phone:owner ? null : '(312) 555-0187 ext 24', failCompletion:!owner,
  });
  const timeline = page.getByRole('list',{name:'Route stops'});
  const pickupRow = timeline.getByRole('listitem').filter({hasText:pickup.place});
  const firstDelivery = timeline.getByRole('listitem').filter({hasText:delivery.place});
  const lastDelivery = timeline.getByRole('listitem').filter({hasText:'Westside Distribution'});
  const openRows = timeline.locator('li > details[open]');
  async function verifyFocus(row) {
    await row.locator(':scope > details[open]').waitFor();
    assert.equal(await openRows.count(),1,'Only the selected stop is expanded.');
    const current = timeline.locator('li[data-current]');
    assert.equal(await current.count(),1);
    assert.ok(await current.locator('details').first().evaluate(el => el.open));
  }
  async function screenshot(name) {
    if (process.env.QA_SCREEN_DIR && !owner) {
      await page.screenshot({path:process.env.QA_SCREEN_DIR + '/guided-' + name + '.png',style:'nextjs-portal {display:none !important}'});
    }
  }
  try {
    await verifyFocus(pickupRow);
    await page.getByText('0 of 3 stops complete').waitFor();
    await checkButton(page,pickupRow.getByRole('button',{name:'Arrive at shipper'}));
    const broker = pickupRow.getByRole('link',{name:/call broker/i});
    if (owner) {
      assert.equal(await broker.count(),0,'A missing broker number never produces a dial link.');
      const options = pickupRow.locator('summary').getByText('Call broker',{exact:true});
      await options.tap();
      await pickupRow.getByText('No assigned broker phone on this load.').waitFor();
      const entry = pickupRow.getByRole('textbox',{name:'Broker phone'});
      await entry.fill('312-555-0144');
      const dial = pickupRow.getByRole('link',{name:'Call 312-555-0144'});
      assert.equal(await dial.getAttribute('href'),'tel:+13125550144');
      await options.tap();
    } else {
      assert.equal(await broker.getAttribute('href'),'tel:+13125550187;ext=24');
      await broker.tap();
      assert.deepEqual(await page.evaluate(() => window.fixtureHandoffs),['tel:+13125550187;ext=24']);
    }
    await screenshot('pickup');
    await pickupRow.getByRole('button',{name:'Arrive at shipper'}).tap();
    assert.equal(await page.getByRole('dialog',{name:'Arrival email'}).isVisible(),false);
    const completePickup = pickupRow.getByRole('button',{name:'Complete pickup',exact:true});
    await completePickup.tap();
    if (!owner) {
      await pickupRow.getByRole('alert').waitFor();
      await verifyFocus(pickupRow);
      assert.deepEqual(completions,[]);
      await completePickup.tap();
    }
    await verifyFocus(firstDelivery);
    assert.deepEqual(completions,['pickup-1']);
    await page.getByText('1 of 3 stops complete').waitFor();
    assert.match(await pickupRow.locator('summary').first().innerText(),/completed/i);
    await screenshot('delivery');
    await page.getByRole('button',{name:'Review completed pickup',exact:true}).tap();
    await pickupRow.getByRole('button',{name:'Email arrival update'}).waitFor();
    assert.equal(await openRows.count(),1);
    await pickupRow.locator('summary').first().tap();
    await verifyFocus(firstDelivery);
    await page.reload();
    await verifyFocus(firstDelivery);
    assert.deepEqual(completions,['pickup-1']);
    await firstDelivery.getByRole('button',{name:'Complete delivery 1',exact:true}).tap();
    await verifyFocus(lastDelivery);
    await page.getByText('2 of 3 stops complete').waitFor();
    await lastDelivery.getByRole('button',{name:'Complete delivery 2',exact:true}).tap();
    const completed = page.locator('details[data-compact] > summary').filter({hasText:'Chicago, IL → Madison, WI'});
    await completed.waitFor({state:'attached'});
    const completedCard = completed.locator('..');
    assert.equal(await completedCard.evaluate(card => card.open),false);
    const row = await completed.textContent();
    assert.match(row,/Completed/);
    assert.match(row,/POD missing/);
    assert.match(row,/FIX-100/);
    assert.doesNotMatch(row,/Fixture brokerage|Appointment|Pickup number|Next stop|\$/);
    await completed.waitFor({state:'visible'});
    await screenshot('completed');
    await completed.tap();
    assert.equal(await completedCard.evaluate(card => card.open),true);
    await completedCard.getByText(/Fixture brokerage.*FIX-100/).first().waitFor();
    await completed.tap();
    await page.reload();
    await completed.waitFor({state:'attached'});
    assert.equal(await completedCard.evaluate(card => card.open),false);
    assert.deepEqual(completions,['pickup-1','delivery-1','delivery-2']);
    check();
  } finally {
    await context.close();
  }
}

async function arrivalWithPreviousPod(browser, owner, result) {
  const {page,context,arrivals,podMailRequests,podStatusChecks,check} = await visit(browser,{width:390,height:844},{
    owner, multiStop:true, arrivalPod:result,
  });
  try {
    const current = page.getByRole('listitem').filter({hasText:'Westside Distribution'});
    const maps = current.getByRole('link',{name:/in Google Maps/});
    assert.equal(new URL(await maps.getAttribute('href')).searchParams.get('destination'),'300 Fixture Lane, Madison, WI 53704');
    await current.getByRole('button',{name:'Arrive at receiver'}).tap();
    await current.getByRole('button',{name:'Email arrival update'}).tap();
    const sheet = page.getByRole('dialog',{name:'Arrival email'});
    await sheet.waitFor();
    const pod = sheet.getByRole('checkbox',{name:new RegExp(previousPodName)});
    assert.equal(await pod.isChecked(),true);
    assert.match(await sheet.innerText(),/Delivery 1 · delivery-1-signed\.pdf/);
    assert.match(await sheet.innerText(),/Westside Distribution, 300 Fixture Lane, Madison, WI 53704 USA on/);
    assert.equal(await sheet.getByText(/rejected\.pdf/).count(),0);
    assert.equal(await sheet.getByRole('link',{name:'Open in Mail'}).count(),0);
    assert.deepEqual(await page.evaluate(() => window.fixtureHandoffs || []),[]);
    assert.deepEqual(podMailRequests,[],'Opening the review must never send mail.');

    await sheet.getByRole('button',{name:'Receiver',exact:true}).tap();
    assert.equal(await pod.count(),0,'The second receiver cannot receive the first receiver’s POD.');
    assert.equal(await sheet.getByRole('button',{name:'Send with POD'}).count(),0);
    const receiverDraft = sheet.getByRole('link',{name:'Open in Mail'});
    assert.equal(new URL(await receiverDraft.getAttribute('href')).pathname,'westside@example.test');
    await sheet.getByRole('button',{name:'Assigned broker'}).tap();
    assert.equal(await pod.isChecked(),true);
    assert.equal(podMailRequests.length,0);

    const send = sheet.getByRole('button',{name:'Send with POD',exact:true});
    await send.tap();
    if (result === 'review') {
      await sheet.getByRole('button',{name:'Check send status'}).tap();
    }
    if (result !== 'attachment_limit') {
      await sheet.getByText(/submitted to assigned@example\.test/i).waitFor();
    } else {
      const share = sheet.getByRole('button',{name:'Share POD in Mail',exact:true});
      await share.waitFor();
      await sheet.getByRole('button',{name:'Copy recipient',exact:true}).tap();
      assert.equal(await page.evaluate(()=>window.fixtureClipboard),'assigned@example.test');
      await share.tap();
      await page.waitForFunction(()=>window.fixtureSharedFiles?.length === 1);
      assert.deepEqual(await page.evaluate(()=>window.fixtureSharedFiles),[
        {name:previousPodName,type:'application/pdf',contents:previousPodBytes.toString()},
      ]);
      const message = await page.evaluate(()=>window.fixtureSharedMessage);
      assert.match(message.title,/delivery 2.*FIX-100/i);
      assert.match(message.text,/Westside Distribution, 300 Fixture Lane, Madison, WI 53704 USA on/);
    }
    assert.equal(arrivals(),1);
    assert.equal(podMailRequests.length,1);
    assert.equal(podStatusChecks.length,result === 'review' ? 1 : 0);
    assert.deepEqual(await page.evaluate(() => window.fixtureHandoffs || []),[]);
    check();
  } finally {await context.close();}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
const browser = await chromium.launch({headless:true, executablePath:process.env.TEST_CHROMIUM_PATH || undefined});
try {
  for (const [timeEnabled,facility,requested] of [[true,false,false],[false,true,false],[true,true,true],[false,false,true]]) {
    const {page,context,arrivals,check} = await visit(browser,{width:390,height:844},{
      autoBroker:true,facility,timeEnabled,multiStop:true,
      configureStops(stops) {
        if (requested) stops[0].arrivalNotifyEmail='first-shipper@example.test';
        if (requested) stops[1].arrivalNotifyEmail='first-receiver@example.test';
        // A different receiver always has an opted-in contact. It must never affect this delivery.
        stops[2].arrivalNotifyEmail='another-receiver@example.test';
        stops[1].terminalRules={sendDocument:false,awaitBrokerOk:false};
      },
    });
    const timeline=page.getByRole('list',{name:'Route stops'});
    const shipper=timeline.getByRole('listitem').filter({hasText:pickup.place});
    const receiver=timeline.getByRole('listitem').filter({hasText:delivery.place});
    async function verifyArrival(row,role) {
      await row.getByText('Dispatch email queued.',{exact:true}).waitFor();
      await row.getByText('Broker arrival email queued.',{exact:true}).waitFor();
      assert.equal(await row.getByText(role+' arrival email queued.',{exact:true}).count(),requested ? 1 : 0);
      assert.equal(await row.getByRole('button',{name:/^Email (shipper|receiver|arrival update)$/i}).count(),0);
      assert.equal(await page.getByRole('dialog',{name:'Arrival email'}).count(),0);
      assert.deepEqual(await page.evaluate(()=>window.fixtureHandoffs||[]),[]);
    }
    await shipper.getByRole('button',{name:'Arrive at shipper',exact:true}).tap();
    await verifyArrival(shipper,'Shipper');
    assert.equal(arrivals(),1);
    await shipper.getByRole('button',{name:'Complete pickup',exact:true}).tap();
    await receiver.getByRole('button',{name:'Arrive at receiver',exact:true}).tap();
    await verifyArrival(receiver,'Receiver');
    await receiver.getByRole('button',{name:'Confirm check-in',exact:true}).waitFor();
    await receiver.getByRole('button',{name:'Add POD',exact:true}).waitFor();
    assert.equal(new URL(await receiver.getByRole('link',{name:'Email broker',exact:true}).getAttribute('href')).pathname,'assigned@example.test');
    await page.reload();
    await verifyArrival(receiver,'Receiver');
    assert.equal(arrivals(),2,'Reloading a recorded stop must not queue another email.');
    check(); await context.close();
  }
  await arrivalWithPreviousPod(browser,false,'accepted');
  await arrivalWithPreviousPod(browser,true,'accepted');
  await arrivalWithPreviousPod(browser,false,'attachment_limit');
  await arrivalWithPreviousPod(browser,false,'review');
  for (const viewport of [{width:390,height:844},{width:375,height:667}]) {
    const {page,context,arrivals,check} = await visit(browser,viewport);
    const arrive = page.getByRole('button',{name:'Arrive at shipper',exact:true});
    await arrive.waitFor();
    console.log('Arrival', viewport, await checkButton(page,arrive));
    assert.equal(arrivals(),0);
    await arrive.click();
    await page.getByRole('button',{name:'Email arrival update',exact:true}).first().click();
    const draft = page.getByRole('dialog',{name:'Arrival email'});
    await draft.waitFor();
    const open = draft.getByRole('link',{name:'Open in Mail'});
    const mail = new URL(await open.getAttribute('href'));
    assert.equal(decodeURIComponent(mail.pathname),'assigned@example.test');
    assert.match(mail.searchParams.get('subject'),/FIX-100/);
    assert.match(mail.searchParams.get('body'),/Fixture Cold Storage/);
    const box = await open.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height,'Draft action is visible on phone.');
    assert.equal(await draft.getByRole('button',{name:'Shipper',exact:true}).count(),0);
    assert.equal(await draft.getByRole('textbox',{name:'Shipper email'}).count(),0);
    await open.click();
    assert.equal(await page.evaluate(() => new URL(window.fixtureHandoffs.at(-1)).pathname),'assigned@example.test');
    await page.keyboard.press('Escape');
    await draft.waitFor({state:'hidden'});
    const reopen = page.getByRole('button',{name:'Email arrival update',exact:true}).first();
    await reopen.waitFor();
    console.log('After arrival',viewport,await checkButton(page,reopen));
    await reopen.click();
    await draft.waitFor();
    await page.reload();
    await reopen.waitFor();
    await reopen.click();
    await draft.waitFor();
    assert.equal(arrivals(),1,'Opening or reloading an arrival draft must not record arrival twice.');
    check();
    await context.close();
  }
  for (const options of [{arrived:true,facility:true},{broker:false,timeEnabled:false,facility:true}]) {
    const {page,context,arrivals,check} = await visit(browser,{width:390,height:844},options);
    const action = options.arrived ? 'Email arrival update' : 'Arrive at shipper';
    await page.getByRole('button',{name:action,exact:true}).first().click();
    if (!options.arrived) await page.getByRole('button',{name:'Email arrival update',exact:true}).first().click();
    const draft = page.getByRole('dialog',{name:'Arrival email'});
    await draft.waitFor();
    const launch = draft.getByRole('link',{name:'Open in Mail'});
    const assigned = draft.getByRole('button',{name:'Assigned broker'});
    assert.equal(await assigned.getAttribute('aria-pressed'),'true');
    if (options.broker === false) {
      await draft.getByText(/confirm the broker email/i).waitFor();
      assert.equal(await launch.count(),0,'A listed facility is never silently substituted for a missing broker.');
      assert.equal(arrivals(),1);
      assert.deepEqual(await page.evaluate(() => window.fixtureHandoffs || []),[]);
    } else {
      assert.equal(new URL(await launch.getAttribute('href')).pathname,'assigned@example.test');
      assert.equal(arrivals(),0);
    }
    await draft.getByRole('button',{name:'Shipper',exact:true}).click();
    assert.equal(new URL(await launch.getAttribute('href')).pathname,'shipper@example.test');
    check();
    await context.close();
  }
  await pickupBolHandoff(browser);
  await driverProfilePreview(browser);
  await carrierConfirmsStops(browser);
  await guidedStops(browser,false);
  await guidedStops(browser,true);
  await acceptTrainingLoad(browser);
  await historyWeekForPods(browser);
  // An out-of-order stop keeps its own confirmation, draft and first offline timestamp.
  const {page,context,arrivals,check} = await visit(browser,{width:390,height:844});
  const receiver = page.getByRole('listitem').filter({hasText:delivery.place});
  await receiver.locator('summary').first().click();
  await receiver.getByRole('button',{name:'Arrive at receiver'}).click();
  await receiver.getByRole('button',{name:'Back',exact:true}).click();
  assert.equal(arrivals(),0);
  await context.setOffline(true);
  await receiver.getByRole('button',{name:'Arrive at receiver'}).click();
  await receiver.getByRole('button',{name:'Confirm arrival'}).click();
  await receiver.getByRole('button',{name:'Email arrival update'}).click();
  const draft = page.getByRole('dialog',{name:'Arrival email'});
  await draft.waitFor();
  assert.match(await draft.innerText(),/Saved on this phone/);
  assert.match(await draft.innerText(),/Fixture Receiving/);
  assert.equal(arrivals(),0);
  await draft.getByRole('button',{name:'Close arrival email'}).click();
  const waiting = receiver.getByRole('button',{name:'Waiting for arrival to sync…',exact:true});
  assert.equal(await waiting.isDisabled(),true,'Completion waits for the pending arrival to sync.');
  await receiver.getByRole('button',{name:'Email arrival update'}).click();
  await context.setOffline(false);
  await draft.getByText('Dispatch email queued.').waitFor();
  assert.equal(arrivals(),1);
  await draft.getByRole('button',{name:'Close arrival email'}).click();
  assert.equal(await receiver.getByRole('button',{name:'Complete delivery',exact:true}).isEnabled(),true);
  check();
  await context.close();
} finally {
  await browser.close();
}
}
