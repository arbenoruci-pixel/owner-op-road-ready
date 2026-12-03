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

async function visit(browser, viewport, options = {}) {
  const context = await browser.newContext({viewport, isMobile:true, hasTouch:true, serviceWorkers:'block'});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const sessionUser = {id:uid, email:'driver@example.test', aud:'authenticated', role:'authenticated', app_metadata:{}, user_metadata:{}};
  await context.addInitScript(({sessionUser}) => {
    document.addEventListener('click', event => {
      const anchor = event.target.closest?.('a[href^="mailto:"],a[href^="tel:"]');
      if (anchor) {
        event.preventDefault();
        window.fixtureHandoffs = [...(window.fixtureHandoffs || []), anchor.href];
      }
    }, true);
    const expires_at = Math.floor(Date.now()/1000) + 3600;
    const segment = data => btoa(JSON.stringify(data)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_');
    const token = segment({alg:'HS256',typ:'JWT'}) + '.' + segment({sub:sessionUser.id,exp:expires_at,role:'authenticated'}) + '.c3ludGhldGlj';
    localStorage.setItem('road-ready-leased-operator-v1',JSON.stringify({access_token:token,refresh_token:'fixture',token_type:'bearer',expires_in:3600,expires_at,user:sessionUser}));
  }, {sessionUser});
  const stops = [{...pickup}, {...delivery}];
  if (options.multiStop) stops.push({...delivery,key:'delivery-2',number:2,place:'Westside Distribution',address:'300 Fixture Lane, Madison, WI 53704',reference:'DEL-200'});
  if (options.podDates) {
    const {prior,current,corrected} = options.podDates;
    stops[0].doneAt = prior;
    stops[1].pods = [{id:'first-pod',name:'first.pdf',attachedAt:prior}];
    stops[2].pods = [{id:'last-pod',name:'last.pdf',attachedAt:corrected ? prior : current,rejected:corrected}];
    if (corrected) stops[2].pods.push({id:'replacement-pod',name:'correction.pdf',attachedAt:current});
  }
  const completions = [];
  let failCompletion = Boolean(options.failCompletion);
  if (options.facility) stops[0].note += '\nShipper email: shipper@example.test';
  if (options.arrived) stops[0].arrivedAt = '2026-12-02T16:00:00Z';
  if (options.timeEnabled === false) stops[0].arrivalTimeEnabled = false;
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
    if (url.origin === origin && (req.method() === 'GET' || url.pathname.startsWith('/__nextjs')) && !url.pathname.startsWith('/api/')) return route.continue();
    const name = url.pathname.split('/').pop();
    let data;
    if (!url.hostname.endsWith('.supabase.co')) {
      unexpected.push(req.method() + ' ' + url.pathname);
      return route.abort();
    }
    if (req.method() === 'OPTIONS') return route.fulfill({status:204});
    switch (name) {
      case 'rr_lease_open_driver_workspace':
        data = [options.owner ? {...operator,workspace_kind:'carrier',driver_user_id:null,carrier_user_id:uid} : operator];
        break;
      case 'rr_lease_loads': data = [{...load,load_number:options.ratecon ? 'TEST-FIX-100' : load.load_number,broker_rules:{
        ...(options.broker === false ? {} : load.broker_rules),
        ...(options.phone ? {brokerPhone:options.phone} : {}),
      }}]; break;
      case 'rr_lease_driver_route': data = stops; break;
      case 'rr_driver_notices': data = {items:[],total:0}; break;
      case 'rr_lease_documents':
        data = url.searchParams.has('kind') ? (options.ratecon?.doc || null) : options.ratecon ? [options.ratecon.doc] : [];
        break;
      case 'rr_lease_download_chunk':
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
      case 'rr_driver_detention_stops': case 'rr_pickup_bol_list':
      case 'rr_lease_pod_correction_loads': data = []; break;
      case 'rr_lease_driver_stop_done': {
        const body = req.postDataJSON();
        assert.equal(body.p_load_id,loadId);
        const stop = stops.find(stop => stop.key === body.p_stop_key);
        assert.ok(stop);
        if (failCompletion) {
          failCompletion = false;
          return route.fulfill({status:409,json:{code:'40001',message:'Fixture stop was not saved. Retry.'}});
        }
        stop.doneAt ||= new Date().toISOString();
        completions.push(stop.key);
        data = true;
        break;
      }
      case 'rr_lease_driver_stop_arrive': case 'rr_lease_driver_stop_arrive_at': {
        const body = req.postDataJSON();
        assert.equal(body.p_load_id,loadId);
        const stop = stops.find(stop => stop.key === body.p_stop_key);
        assert.ok(stop);
        arrivals++;
        stop.arrivedAt = body.p_reported_at || new Date().toISOString();
        stop.officeNotice = 'queued';
        data = {arrivedAt:stop.arrivedAt,officeNotice:stop.officeNotice};
        break;
      }
      default: unexpected.push(req.method() + ' ' + url.pathname); return route.abort();
    }
    return route.fulfill({json:data});
  });
  await page.goto(origin + '/operator',{waitUntil:'domcontentloaded',timeout:30000});
  const ready = options.podDates ? 'No assigned loads.' : pickup.place;
  await page.getByText(ready,{exact:true}).first().waitFor({timeout:15000}).catch(async error => {
    console.error(await page.locator('body').innerText(), unexpected, errors); throw error;
  });
  return {page, context, completions, arrivals:() => arrivals, check() {
    assert.deepEqual(errors,[]);
    assert.deepEqual(unexpected,[]);
  }};
}

async function historyWeekForPods(browser) {
  const current = new Date();
  const prior = new Date(current.getTime() - 7 * 86400000);
  for (const corrected of [false,true]) {
    const {page,context,check} = await visit(browser,{width:375,height:667},{
      multiStop:true,podDates:{prior:prior.toISOString(),current:current.toISOString(),corrected},
    });
    try {
      const completed = page.locator('details[data-compact] > summary').filter({hasText:load.load_number});
      const emptyWeek = page.getByText('No completed loads in this week.');
      await (corrected ? emptyWeek : completed).waitFor();
      await page.locator('summary').filter({hasText:/^Week of/}).click();
      const week = page.getByLabel('Week',{exact:true});
      const lastWeek = new Date((await week.inputValue()) + 'T12:00:00Z');
      lastWeek.setUTCDate(lastWeek.getUTCDate()-7);
      await week.fill(lastWeek.toISOString().slice(0,10));
      await (corrected ? completed : emptyWeek).waitFor();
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
    await page.getByRole('button',{name:'Close arrival email'}).tap();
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
    const completed = page.locator('summary').filter({hasText:load.load_number}).filter({hasText:/completed/i});
    await completed.waitFor({state:'attached'});
    const completedCard = completed.locator('..');
    assert.equal(await completedCard.evaluate(card => card.open),false);
    const row = await completed.textContent();
    assert.match(row,/FIX-100/);
    assert.doesNotMatch(row,/Appointment|Pickup number|Next stop|\$|Delivery 2/);
    await completed.waitFor({state:'visible'});
    await screenshot('completed');
    await completed.tap();
    assert.equal(await completedCard.evaluate(card => card.open),true);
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

const browser = await chromium.launch({headless:true, executablePath:process.env.TEST_CHROMIUM_PATH || undefined});
try {
  for (const viewport of [{width:390,height:844},{width:375,height:667}]) {
    const {page,context,arrivals,check} = await visit(browser,viewport);
    const arrive = page.getByRole('button',{name:'Arrive at shipper',exact:true});
    await arrive.waitFor();
    console.log('Arrival', viewport, await checkButton(page,arrive));
    assert.equal(arrivals(),0);
    await arrive.click();
    const draft = page.getByRole('dialog',{name:'Arrival email'});
    await draft.waitFor();
    const open = draft.getByRole('link',{name:'Open in Mail'});
    const mail = new URL(await open.getAttribute('href'));
    assert.equal(decodeURIComponent(mail.pathname),'assigned@example.test');
    assert.match(mail.searchParams.get('subject'),/FIX-100/);
    assert.match(mail.searchParams.get('body'),/Fixture Cold Storage/);
    const box = await open.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height,'Draft action is visible on phone.');
    await draft.getByRole('button',{name:'Shipper',exact:true}).click();
    assert.equal(await draft.getByRole('button',{name:'Open in Mail'}).isDisabled(),true);
    await draft.getByRole('textbox',{name:'Shipper email'}).fill('dock@example.test');
    assert.equal(new URL(await open.getAttribute('href')).pathname,'dock@example.test');
    await open.click();
    assert.equal(await page.evaluate(() => new URL(window.fixtureHandoffs.at(-1)).pathname),'dock@example.test');
    await draft.getByRole('button',{name:'Assigned broker'}).click();
    assert.equal(new URL(await open.getAttribute('href')).pathname,'assigned@example.test');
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
  for (const options of [{arrived:true,facility:true},{broker:false,timeEnabled:false}]) {
    const {page,context,arrivals,check} = await visit(browser,{width:390,height:844},options);
    const action = options.arrived ? 'Email arrival update' : 'Arrive at shipper';
    await page.getByRole('button',{name:action,exact:true}).first().click();
    const draft = page.getByRole('dialog',{name:'Arrival email'});
    await draft.waitFor();
    if (options.facility) {
      assert.equal(new URL(await draft.getByRole('link',{name:'Open in Mail'}).getAttribute('href')).pathname,'shipper@example.test');
      assert.equal(arrivals(),0);
    } else {
      assert.equal(await draft.getByRole('textbox',{name:'Shipper email'}).inputValue(),'');
      assert.equal(await draft.getByRole('button',{name:'Open in Mail'}).isDisabled(),true);
      await draft.getByRole('button',{name:'Assigned broker'}).click();
      assert.match(await draft.innerText(),/confirm the broker email/);
      assert.equal(arrivals(),1);
    }
    check();
    await context.close();
  }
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
