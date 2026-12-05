import test from 'node:test';
import assert from 'node:assert/strict';
import {quarterDistance} from './quarterDistance.js';
import {quarterTeamMileage} from './officerTeamMileage.js';

const day='2025-05-08', unit='0017', zone='America/Chicago';
const stable=v=>v && typeof v==='object' ? (Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}') : JSON.stringify(v);
function seal(sig) {
  let h=2166136261;
  for(const char of stable(sig.certifiedContent))h=Math.imul(h^char.charCodeAt(0),16777619)>>>0;
  sig.certifiedFingerprint='rods-110.1.0-'+h.toString(16).padStart(8,'0');return sig;
}
function book(driver,partner,from,to,miles,date=day) {
  const form={driver:driver.toUpperCase(),coDrivers:partner.toUpperCase(),truck:unit};
  const events=[{status:'OFF',startMin:0,endMin:from,manualMiles:0},{status:'DRIVING',startMin:from,endMin:to,manualMiles:miles},
    {status:'SB',startMin:to,endMin:1440,manualMiles:0}];
  const content={version:1,day:date,form,dayForm:{},events,homeTimezone:zone,miles};
  return {signatureByDay:{[date]:seal({signed:true,driverName:driver,certifiedContent:content,certificationContext:{form,homeTimezone:zone}})},
    certifyStatus:{[date]:'Certified'},manualMilesByDay:{[date]:miles},eventsByDay:{[date]:structuredClone(events)}};
}
function sample(date=day) {
  const state={...book('June Royce','Kai',60,300,90.30,date),activeDriverId:'a',
    teamDrivers:[{id:'a',name:'June Royce'},{id:'b',name:'Kai Dean'}],
    teamLogbooksByDriverId:{b:book('Kai Dean','June Royce',300,500,65.44,date)}};
  const owner={mileageImports:[{date,timezone:zone,transactionId:'demo-trip-1',truck:unit,state:'WI',miles:158.07,provider:'Motive'}]};
  return {state,owner,date};
}
function run({state,owner,date}, driverId='a',truck=unit) {
  const quarter=date.slice(0,4)+'-Q'+Math.ceil(Number(date.slice(5,7))/3);
  const report=quarterDistance({state,owner,driverId,truck,quarter});
  return quarterTeamMileage({state,report});
}
function changeSigned(b,patch) {
  const sig=b.signatureByDay[day];patch(sig.certifiedContent);seal(sig);
}
test('signed personal driving windows reconcile both sides without changing any source',()=>{
  const f=sample(), before=structuredClone(f);
  const out=run(f), a=out.confirmedDays[0];
  assert.equal(out.reviewDays.length,0);
  assert.deepEqual(a.driverMiles,[90.30,65.44]);assert.equal(a.teamMiles,155.74);
  assert.equal(a.difference,2.33);assert.equal(a.gatewayDayAligned,true);
  assert.deepEqual(run(f,'b').days[0].driverMiles,[65.44,90.30]);
  assert.deepEqual(f,before);assert.equal(run(f,'a','17').days.length,0);
  f.owner.mileageImports[0].miles=153.34;assert.equal(run(f).days[0].difference,-2.4);
});
test('a missing partner, duplicate totals without personal miles, or missing explicit miles stay open',()=>{
  const f=sample(); delete f.state.teamLogbooksByDriverId.b;
  assert.equal(run(f).reviewDays[0].teamMiles,null);
  const g=sample(), b=g.state.teamLogbooksByDriverId.b;
  b.manualMilesByDay[day]=90.30; changeSigned(b,c=>{c.miles=90.30;c.events=[{status:'OFF',startMin:0,endMin:1440,manualMiles:0}];});
  assert.match(run(g).days[0].reason,/daily total/);
  const z=sample();delete z.state.manualMilesByDay[day];assert.equal(run(z).days[0].status,'review');
});
test('both identities, units, duty intervals and the independent signature are required',()=>{
  const cases=[
    f=>changeSigned(f.state.teamLogbooksByDriverId.b,c=>{c.form.coDrivers='Someone Else';}),
    f=>{f.state.formByDay={[day]:{truck:'17'}};},
    f=>{f.state.teamLogbooksByDriverId.b=book('Kai Dean','June Royce',290,540,65.44);},
    f=>{f.state.teamLogbooksByDriverId.b.signatureByDay[day].needsRecertification=true;},
    f=>{f.state.signatureByDay[day].certifiedContent.form.driver='Other';},
    f=>{f.state.eventsByDay[day][1].manualMiles=10;},
    f=>{f.state.teamDrivers.push({id:'c',name:'Kai Watts'});},
    f=>{f.state.teamDrivers.push({id:'c',name:'Sam Quinn'});f.state.teamLogbooksByDriverId.c=book('Sam Quinn','Kai',900,1000,18);},
  ];
  for(const mutate of cases){const f=sample();mutate(f);const r=run(f);assert.equal(r.confirmedDays.length,0);assert.equal(r.days[0].difference,null);}
});
test('divergent active/archive copies, driver clocks and gateway timezones keep uncertainty visible',()=>{
  const a=sample();a.state.teamLogbooksByDriverId.a=structuredClone(a.state);
  assert.equal(run(a).confirmedDays.length,1);
  const copy=a.state.teamLogbooksByDriverId.a;changeSigned(copy,c=>{c.form.trailer='TEST';});
  assert.match(run(a).days[0].reason,/Two saved copies/);
  const f=sample();delete f.owner.mileageImports[0].timezone;
  assert.equal(run(f).days[0].gatewayDayAligned,false);assert.match(run(f).days[0].reason,/unconfirmed/);
  f.owner.mileageImports[0].timezone='UTC';assert.equal(run(f).days[0].difference,null);
  const daylight=sample('2025-11-02');assert.match(run(daylight).days[0].reason,/time offsets/);
});
test('source identity changes when the second signature changes; missing gateway never becomes zero',()=>{
  const f=sample(), key=run(f).days[0].sourceKey;
  changeSigned(f.state.teamLogbooksByDriverId.b,c=>{c.form.trailer='FLEET-B';});
  assert.notEqual(run(f).days[0].sourceKey,key);
  f.owner.mileageImports=[];const a=run(f).days[0];assert.equal(a.teamMiles,155.74);assert.equal(a.gatewayMiles,null);assert.equal(a.difference,null);
});
test('different trucks, quarters and personal-only records do not acquire team totals',()=>{
  const f=sample();
  const r=quarterDistance({state:f.state,owner:f.owner,driverId:'a',truck:unit,quarter:'2025-Q3'});
  assert.deepEqual(quarterTeamMileage({state:f.state,report:r}).days,[]);
  f.state.teamLogbooksByDriverId={}; const sig=f.state.signatureByDay[day];sig.certifiedContent.form.coDrivers=''; seal(sig);
  assert.deepEqual(run(f).days,[]);
});
