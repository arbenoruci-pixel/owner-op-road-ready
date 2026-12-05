import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateTruckAudit} from './truckAuditRules.js';

const period = {start:'2026-07-01',end:'2026-09-30'};
const selection = {truck:'228',driverId:'driver-a',period,today:'2026-12-05',baseJurisdiction:'NJ',
  profile:{dot:true,eldExempt:true,rodsRequired:true,controlled30Days:true,ifta:true,irp:true,isIftaLicensee:true}};
const row = (id, fields = {}) => ({ruleId:id, truck:'228',driverId:'driver-a',periodStart:period.start,periodEnd:period.end,status:'verified',sourceRef:'original-a',...fields});
const get = (id, evidence = [], options = {}) => evaluateTruckAudit({...selection,evidence,...options}).items.find(item=>item.id===id);

test('unknown applicability never claims evidence is missing, even if sources are empty', () => {
  const result = evaluateTruckAudit({truck:'228',period,profile:{}});
  assert.equal(result.counts.missing, 0);
  assert.equal(result.items.length, result.counts.review);
  assert.equal(result.groups.length, 3);
  assert.equal(get('irp-cab',[],{profile:{irp:false}}).state,'notApplicable');
  assert.equal(get('dot-dvir',[],{profile:{dot:true,defectReportRequired:false}}).state,'notApplicable');
});

test('reported ELD exception adjusts expected records; confirmation requires its own scoped proof', () => {
  assert.equal(get('dot-eld').state, 'notApplicable');
  assert.equal(get('dot-exemption').state,'review');
  assert.equal(get('dot-rods').expected,true);
  assert.equal(get('dot-exemption',[row('dot-exemption')]).state,'verified');
  assert.equal(get('dot-support',[row('ifta-distance')]).state,'review');
});

test('wrong truck, driver, carrier or interval and unverifiable file-only rows leave a check open', () => {
  assert.equal(get('irp-trips',[row('irp-trips',{truck:'229'})]).state,'review');
  assert.equal(get('dot-rods',[row('dot-rods',{driverId:'driver-b'})]).state,'review');
  assert.equal(get('dot-rods',[row('dot-rods')],{driverId:''}).state,'review');
  assert.equal(get('irp-trips',[row('irp-trips',{periodEnd:'2026-06-30'})]).state,'review');
  assert.equal(get('irp-trips',[row('irp-trips',{status:'partial'})]).state,'review');
  assert.equal(get('irp-trips',[row('irp-trips',{sourceRef:' '})]).state,'review');
  assert.equal(get('irp-trips',[row('irp-trips')],{period:{start:'2026-02-30',end:'2026-05-01'}}).state,'review');
  assert.equal(get('ifta-return',[row('ifta-return',{carrierId:'fleet-b'})],{carrierId:'fleet-a'}).state,'review');
  assert.equal(get('ifta-return',[row('ifta-return',{carrierId:'fleet-a'})],{carrierId:'fleet-a'}).state,'verified');
});

test('partial-week evidence merges only when reviewed originals cover every date', () => {
  const proof = [row('ifta-fuel',{periodStart:'2026-08-01'}),row('ifta-fuel',{periodEnd:'2026-07-31'})];
  assert.equal(get('ifta-fuel',proof).state,'verified');
  assert.equal(get('ifta-fuel',[proof[0],{...proof[1],periodEnd:'2026-07-30'}]).state,'review');
  assert.equal(get('ifta-fuel',[row('ifta-fuel',{periodEnd:'2026-07-15'})]).state,'review');
  assert.equal(get('ifta-fuel',proof,{today:'2026-08-21'}).state,'review');
});

test('a single supported gap is distinct from no data or conflicting findings', () => {
  const gap = row('irp-trips',{status:'missing',periodStart:'2026-07-02',periodEnd:'2026-07-02',sourceRef:'',note:'One trip has no unit or origin.'});
  assert.equal(get('irp-trips',[gap]).state,'missing');
  assert.equal(get('irp-trips',[gap,row('irp-trips')]).state,'review');
  assert.equal(get('irp-trips',[{...gap,note:''}]).state,'review');
  assert.equal(get('irp-trips',[row('irp-totals')]).state,'review');
});

test('no IFTA filed-return green from annual fleet summary, an ongoing period or a different licensee', () => {
  assert.equal(get('ifta-return',[row('ifta-return',{periodStart:'2026-01-01',periodEnd:'2026-12-31'})]).state,'review');
  assert.equal(get('ifta-return',[],{today:'2026-08-01'}).expected,false);
  assert.equal(get('ifta-return',[],{profile:{ifta:true,isIftaLicensee:false}}).state,'notApplicable');
});

test('NJ retention sources are distinguished and the rules engine is read only', () => {
  assert.equal(get('irp-trips').additionalSources.length,2);
  assert.match(get('irp-trips').retention,/three years.*five years/i);
  assert.deepEqual(get('irp-trips',[],{baseJurisdiction:'IL'}).additionalSources,undefined);
  const input=structuredClone({...selection,evidence:[row('irp-cab')]});
  const before=structuredClone(input); const result=evaluateTruckAudit(input);
  assert.deepEqual(input,before);
  assert.equal(Object.values(result.counts).reduce((a,b)=>a+b,0),result.items.length);
  assert.equal(result.items.some(item=>/POD|ratecon/i.test(item.title)),false);
});

test('state checks appear only for open accounts or positive imported unit miles within the selected period', () => {
  const actual={truck:'Truck 228',state:'NY',date:'2026-08-02',miles:10,mileageBasis:'motive_gateway',sourceDocumentId:'report'};
  const options={...selection,mileage:[actual,{...actual,state:'NM',truck:'229'}, {...actual,state:'KY',miles:0},
    {...actual,state:'CT',periodStart:'2026-06-01',periodEnd:'2026-07-31'}, {...actual,state:'OR',mileageBasis:'estimate'}]};
  const road=evaluateTruckAudit(options).groups.find(g=>g.id==='road-use').items;
  assert.deepEqual(road.map(r=>r.id),['state-ny-hut']);
  assert.equal(road[0].state,'review');assert.equal(road[0].expected,null);
  assert.match(road[0].detail,/Thruway/);
  const accounts={...options,profile:{...options.profile,nyHut:false,kyKyu:true}};
  const applied=evaluateTruckAudit(accounts).groups.find(g=>g.id==='road-use').items;
  assert.equal(applied[0].state,'notApplicable');assert.equal(applied[1].id,'state-ky-kyu');
  assert.equal(applied[1].state,'review');assert.equal(applied[1].expected,true);
  assert.equal(evaluateTruckAudit({...selection,mileage:[{...actual,state:'TX'}]}).groups.length,3);
});
