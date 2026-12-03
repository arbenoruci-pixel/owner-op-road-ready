import assert from 'node:assert/strict';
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
  const sessionUser = {id:uid, email:'driver@example.test', aud:'authenticated', role:'authenticated', app_metadata:{}, user_metadata:{}};
  await context.addInitScript(({sessionUser}) => {
    document.addEventListener('click', event => {
      const anchor = event.target.closest?.('a[href^="mailto:"]');
      if (anchor) {
        event.preventDefault();
        window.fixtureMailHandoffs = [...(window.fixtureMailHandoffs || []), anchor.href];
      }
    }, true);
    const expires_at = Math.floor(Date.now()/1000) + 3600;
    const segment = data => btoa(JSON.stringify(data)).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_');
    const token = segment({alg:'HS256',typ:'JWT'}) + '.' + segment({sub:sessionUser.id,exp:expires_at,role:'authenticated'}) + '.c3ludGhldGlj';
    localStorage.setItem('road-ready-leased-operator-v1',JSON.stringify({access_token:token,refresh_token:'fixture',token_type:'bearer',expires_in:3600,expires_at,user:sessionUser}));
  }, {sessionUser});
  const stops = [{...pickup}, {...delivery}];
  if (options.facility) stops[0].note += '\nShipper email: shipper@example.test';
  if (options.arrived) stops[0].arrivedAt = '2026-12-02T16:00:00Z';
  if (options.timeEnabled === false) stops[0].arrivalTimeEnabled = false;
  let arrivals = 0;
  let unexpected = [];
  const errors = [];
  if (process.env.DEBUG_ARRIVAL_TEST) {
    page.on('console', m => console.log('browser',m.type(),m.text()));
    page.on('requestfailed', r => console.log('failed',r.url(),r.failure()));
    page.on('response', r => console.log('response',r.url().split('?')[0],r.status()));
  }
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
      if (url.origin === origin && url.pathname.startsWith('/api/') && req.method() === 'GET') return route.fulfill({json:{}});
      else {unexpected.push(req.method() + ' ' + url.pathname); return route.abort();}
    }
    if (req.method() === 'OPTIONS') return route.fulfill({status:204});
    switch (name) {
      case 'rr_lease_open_driver_workspace': data = [operator]; break;
      case 'rr_lease_loads': data = [{...load, broker_rules:options.broker === false ? {} : load.broker_rules}]; break;
      case 'rr_lease_driver_route': data = stops; break;
      case 'rr_driver_notices': data = {items:[],total:0}; break;
      case 'rr_lease_documents': case 'rr_driver_detention_stops': case 'rr_pickup_bol_list':
      case 'rr_lease_step3_pod_status': case 'rr_lease_pod_correction_loads': data = []; break;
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
  await page.goto(origin + '/operator');
  await page.getByText(pickup.place, {exact:true}).first().waitFor({timeout:15000}).catch(async error => {
    console.error(await page.locator('body').innerText(), unexpected, errors); throw error;
  });
  return {page, context, arrivals:() => arrivals, check:() => { assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]); }};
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

const browser = await chromium.launch({headless:true, executablePath:process.env.TEST_CHROMIUM_PATH || undefined});
try {
  for (const viewport of [{width:390,height:844},{width:375,height:667}]) {
    const {page,context,arrivals,check} = await visit(browser,viewport);
    const arrive = page.getByRole('button',{name:'Arrive at shipper',exact:true});
    if (process.env.MEASURE_ONLY) {
      await page.screenshot({path:process.env.QA_SCREEN_DIR + '/old-' + viewport.width + '.png'});
      const previous = page.getByRole('button',{name:/arriv(?:e|ed) at (shipper|pickup)/i});
      console.log('Before',viewport,await previous.boundingBox());
      await previous.click();
      const oldEmail = page.getByRole('link',{name:'Email broker about arrival'});
      await oldEmail.waitFor();
      console.log('After tap, click scrolled to',await page.evaluate(() => window.scrollY),'email at',await oldEmail.boundingBox(),'dialog count',await page.getByRole('dialog').count());
      await context.close();
      continue;
    }
    await arrive.waitFor();
    if (process.env.QA_SCREEN_DIR) await page.screenshot({path:process.env.QA_SCREEN_DIR + '/current-' + viewport.width + '.png'});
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
    if (process.env.QA_SCREEN_DIR) await page.screenshot({path:process.env.QA_SCREEN_DIR + '/draft-' + viewport.width + '.png'});
    const box = await open.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height,'Draft action is visible on phone.');
    await draft.getByRole('button',{name:'Shipper',exact:true}).click();
    assert.equal(await draft.getByRole('button',{name:'Open in Mail'}).isDisabled(),true);
    await draft.getByRole('textbox',{name:'Shipper email'}).fill('dock@example.test');
    assert.equal(new URL(await open.getAttribute('href')).pathname,'dock@example.test');
    await open.click();
    assert.equal(await page.evaluate(() => new URL(window.fixtureMailHandoffs.at(-1)).pathname),'dock@example.test');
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
  if (!process.env.MEASURE_ONLY) {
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
  }
} finally {
  await browser.close();
}
